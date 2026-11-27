import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable,
  ScrollView, StyleSheet, Text, TextInput, View, ActivityIndicator
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as SQLite from 'expo-sqlite';
import * as ImagePicker from 'expo-image-picker';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system/legacy';

const BLUE = '#2563EB';
const INK = '#17243B';
const MUTED = '#71809A';
const BG = '#F4F7FC';
const PALETTE = ['#FFFFFF','#EAF2FF','#E9F8F4','#FFF4DF','#FCEEF3','#F0EDFF'];
const DB_NAME = 'trackii.db';
type Tab = 'Home'|'Sheets'|'Habits'|'Schedule'|'AI'|'Settings';
type Habit = {id:string; name:string; days:string; created_at:string};
type HabitLog = {id:string; habit_id:string; completed_date:string; feedback:string|null};
const WEEKDAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const dayKey = (d:Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
type Note = {
  id:string; title:string; body:string; folder:string; color:string;
  created_at:string; updated_at:string; pinned:number; archived:number;
  media_uri:string|null; media_type:string|null; reminder_at:string|null;
};
type AIConfig = { endpoint:string; model:string };
const dbPromise = SQLite.openDatabaseAsync(DB_NAME);

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert:true, shouldPlaySound:true, shouldSetBadge:false,
    shouldShowBanner:true, shouldShowList:true
  })
});

async function initialiseDatabase() {
  const db = await dbPromise;
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      folder TEXT NOT NULL DEFAULT 'Personal',
      color TEXT NOT NULL DEFAULT '#FFFFFF',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      media_uri TEXT,
      media_type TEXT,
      reminder_at TEXT
    );
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notes_updated_idx ON notes(updated_at);
    CREATE TABLE IF NOT EXISTS habits (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      days TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS habit_logs (
      id TEXT PRIMARY KEY NOT NULL,
      habit_id TEXT NOT NULL,
      completed_date TEXT NOT NULL,
      feedback TEXT,
      UNIQUE(habit_id, completed_date),
      FOREIGN KEY(habit_id) REFERENCES habits(id) ON DELETE CASCADE
    );
  `);
  await db.runAsync(
    'INSERT OR IGNORE INTO folders (id,name,created_at) VALUES (?,?,?)',
    'folder-personal','Personal',new Date().toISOString()
  );
  await db.runAsync(
    'INSERT OR IGNORE INTO folders (id,name,created_at) VALUES (?,?,?)',
    'folder-work','Work',new Date().toISOString()
  );
  return db;
}
const makeId = () => `${Date.now()}-${Math.random().toString(36).slice(2,9)}`;
const validDate = (s:string) => {
  const d = new Date(s);
  return !Number.isNaN(d.getTime()) && d.getTime() > Date.now();
};

function AppInner() {
  const [ready,setReady] = useState(false);
  const [unlocked,setUnlocked] = useState(false);
  const [authBusy,setAuthBusy] = useState(false);
  const [tab,setTab] = useState<Tab>('Home');
  const [notes,setNotes] = useState<Note[]>([]);
  const [folders,setFolders] = useState<string[]>(['Personal','Work']);
  const [search,setSearch] = useState('');
  const [folderFilter,setFolderFilter] = useState('All');
  const [editorOpen,setEditorOpen] = useState(false);
  const [editing,setEditing] = useState<Note|null>(null);
  const [title,setTitle] = useState('');
  const [body,setBody] = useState('');
  const [folder,setFolder] = useState('Personal');
  const [color,setColor] = useState(PALETTE[0]);
  const [mediaUri,setMediaUri] = useState<string|null>(null);
  const [mediaType,setMediaType] = useState<string|null>(null);
  const [reminder,setReminder] = useState('');
  const [aiPrompt,setAiPrompt] = useState('');
  const [aiReply,setAiReply] = useState('');
  const [aiBusy,setAiBusy] = useState(false);
  const [apiKey,setApiKey] = useState('');
  const [endpoint,setEndpoint] = useState('https://api.openai.com/v1/chat/completions');
  const [model,setModel] = useState('gpt-4o-mini');
  const [keyLoaded,setKeyLoaded] = useState(false);
  const [darkMode,setDarkMode] = useState(false);
  const [homeSelectedDate,setHomeSelectedDate] = useState(dayKey(new Date()));
  const [habits,setHabits] = useState<Habit[]>([]);
  const [habitLogs,setHabitLogs] = useState<HabitLog[]>([]);
  const [habitModal,setHabitModal] = useState(false);
  const [habitName,setHabitName] = useState('');
  const [habitDays,setHabitDays] = useState<string[]>(['Mon','Tue','Wed','Thu','Fri','Sat','Sun']);
  const [completionHabit,setCompletionHabit] = useState<Habit|null>(null);
  const [completionDate,setCompletionDate] = useState(dayKey(new Date()));
  const [completionFeedback,setCompletionFeedback] = useState('');
  const [completionModal,setCompletionModal] = useState(false);

  const loadData = useCallback(async () => {
    const db = await initialiseDatabase();
    const rows = await db.getAllAsync<Note>('SELECT * FROM notes ORDER BY pinned DESC, updated_at DESC');
    const fs = await db.getAllAsync<{name:string}>('SELECT name FROM folders ORDER BY name COLLATE NOCASE');
    setNotes(rows);
    setFolders(fs.map(x=>x.name));
    setHabits(await db.getAllAsync<Habit>('SELECT * FROM habits ORDER BY created_at DESC'));
    setHabitLogs(await db.getAllAsync<HabitLog>('SELECT * FROM habit_logs ORDER BY completed_date DESC'));
    const savedTheme = await SecureStore.getItemAsync('trackii.theme');
    setDarkMode(savedTheme === 'dark');
    const savedKey = await SecureStore.getItemAsync('trackii.ai.key');
    const savedEndpoint = await SecureStore.getItemAsync('trackii.ai.endpoint');
    const savedModel = await SecureStore.getItemAsync('trackii.ai.model');
    setApiKey(savedKey || '');
    setEndpoint(savedEndpoint || 'https://api.openai.com/v1/chat/completions');
    setModel(savedModel || 'gpt-4o-mini');
    setKeyLoaded(true);
    setReady(true);
  },[]);

  useEffect(()=>{ loadData().catch(e=>Alert.alert('Database error',String(e))); },[loadData]);

  const authenticate = useCallback(async () => {
    setAuthBusy(true);
    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!hasHardware || !enrolled) {
        Alert.alert(
          'Biometrics not configured',
          'Set up a fingerprint or face unlock in your phone settings. Haby will let you continue for this session, but app-level biometric protection is not active.'
        );
        setUnlocked(true);
      } else {
        const result = await LocalAuthentication.authenticateAsync({
          promptMessage:'Unlock Haby',
          cancelLabel:'Cancel',
          fallbackLabel:'Use device passcode',
          disableDeviceFallback:false
        });
        if (result.success) setUnlocked(true);
      }
    } catch {
      Alert.alert('Unlock unavailable','Haby could not open the biometric prompt.');
    } finally { setAuthBusy(false); }
  },[]);

  useEffect(()=>{ if (ready && !unlocked) authenticate(); },[ready,unlocked,authenticate]);

  const toggleTheme = useCallback(async () => {
    const next = !darkMode;
    setDarkMode(next);
    await SecureStore.setItemAsync('trackii.theme',next?'dark':'light').catch(()=>{});
  },[darkMode]);

  const refresh = useCallback(async () => {
    const db = await dbPromise;
    setNotes(await db.getAllAsync<Note>('SELECT * FROM notes ORDER BY pinned DESC, updated_at DESC'));
    const fs = await db.getAllAsync<{name:string}>('SELECT name FROM folders ORDER BY name COLLATE NOCASE');
    setFolders(fs.map(x=>x.name));
  },[]);

  const refreshHabits = useCallback(async()=>{
    const db=await dbPromise;
    setHabits(await db.getAllAsync<Habit>('SELECT * FROM habits ORDER BY created_at DESC'));
    setHabitLogs(await db.getAllAsync<HabitLog>('SELECT * FROM habit_logs ORDER BY completed_date DESC'));
  },[]);
  const visibleNotes = useMemo(()=>notes.filter(n=>
    !n.archived &&
    (folderFilter==='All'||n.folder===folderFilter) &&
    `${n.title} ${n.body} ${n.folder}`.toLowerCase().includes(search.toLowerCase())
  ),[notes,folderFilter,search]);

  function openNewHabit() { setHabitName(''); setHabitDays(['Mon','Tue','Wed','Thu','Fri','Sat','Sun']); setHabitModal(true); }
  async function saveHabit() {
    if (!habitName.trim()) { Alert.alert('Habit name required','Enter a name for this habit.'); return; }
    if (!habitDays.length) { Alert.alert('Choose days','Select at least one day to follow this habit.'); return; }
    const db=await dbPromise;
    await db.runAsync('INSERT INTO habits (id,name,days,created_at) VALUES (?,?,?,?)',makeId(),habitName.trim(),JSON.stringify(WEEKDAYS.filter(d=>habitDays.includes(d))),new Date().toISOString());
    setHabitModal(false); await refreshHabits();
  }
  function openCompletion(h:Habit,date:string) {
    const existing=habitLogs.find(x=>x.habit_id===h.id&&x.completed_date===date);
    setCompletionHabit(h); setCompletionDate(date); setCompletionFeedback(existing?.feedback||''); setCompletionModal(true);
  }
  async function saveCompletion() {
    if (!completionHabit) return;
    const db=await dbPromise;
    await db.runAsync('INSERT OR REPLACE INTO habit_logs (id,habit_id,completed_date,feedback) VALUES (?,?,?,?)',makeId(),completionHabit.id,completionDate,completionFeedback.trim()||null);
    setCompletionModal(false); await refreshHabits();
  }
  async function removeCompletion(habitId:string,date:string) {
    const db=await dbPromise; await db.runAsync('DELETE FROM habit_logs WHERE habit_id=? AND completed_date=?',habitId,date); await refreshHabits();
  }
  async function deleteHabit(h:Habit) {
    Alert.alert('Delete habit?',`Delete “${h.name}” and its completion history?`,[{text:'Cancel',style:'cancel'},{text:'Delete',style:'destructive',onPress:async()=>{const db=await dbPromise;await db.runAsync('DELETE FROM habit_logs WHERE habit_id=?',h.id);await db.runAsync('DELETE FROM habits WHERE id=?',h.id);await refreshHabits();}}]);
  }

  function newNote() {
    setEditing(null); setTitle(''); setBody(''); setFolder(folderFilter==='All'?'Personal':folderFilter);
    setColor(PALETTE[0]); setMediaUri(null); setMediaType(null); setReminder(''); setEditorOpen(true);
  }
  function editNote(n:Note) {
    setEditing(n); setTitle(n.title); setBody(n.body); setFolder(n.folder);
    setColor(n.color); setMediaUri(n.media_uri); setMediaType(n.media_type);
    setReminder(n.reminder_at || ''); setEditorOpen(true);
  }
  async function chooseMedia(kind:'image'|'video') {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { Alert.alert('Permission required','Allow media access to attach files to a sheet.'); return; }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes:kind==='image'?['images']:['videos'],
      quality:0.9
    });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    try {
      const dir = `${FileSystem.documentDirectory}trackii-media/`;
      await FileSystem.makeDirectoryAsync(dir,{intermediates:true}).catch(()=>{});
      const ext = asset.uri.split('.').pop()?.split('?')[0] || (kind==='image'?'jpg':'mp4');
      const dest = `${dir}${makeId()}.${ext}`;
      await FileSystem.copyAsync({from:asset.uri,to:dest});
      setMediaUri(dest); setMediaType(kind);
    } catch {
      setMediaUri(asset.uri); setMediaType(kind);
      Alert.alert('Media note','The selected media will be referenced from its original location. If it becomes unavailable, attach it again.');
    }
  }

  async function saveNote() {
    if (!title.trim() && !body.trim()) { Alert.alert('Empty sheet','Add a title or some text before saving.'); return; }
    const db = await dbPromise;
    const now = new Date().toISOString();
    const id = editing?.id || makeId();
    await db.runAsync(
      `INSERT OR REPLACE INTO notes
      (id,title,body,folder,color,created_at,updated_at,pinned,archived,media_uri,media_type,reminder_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,title.trim()||'Untitled sheet',body,folder,color,
      editing?.created_at||now,now,editing?.pinned||0,editing?.archived||0,
      mediaUri,mediaType,reminder.trim()||null
    );
    if (reminder.trim()) {
      if (validDate(reminder)) {
        await Notifications.scheduleNotificationAsync({
          content:{title:title.trim()||'Haby reminder',body:'Your reminder is due.'},
          trigger:{type:Notifications.SchedulableTriggerInputTypes.DATE,date:new Date(reminder)}
        }).catch(()=>Alert.alert('Reminder saved','The reminder was saved, but the notification could not be scheduled.'));
      } else {
        Alert.alert('Check reminder date','Use a future date/time like 2026-12-01T09:30.');
      }
    }
    setEditorOpen(false); await refresh();
  }

  async function deleteNote(n:Note) {
    Alert.alert('Delete sheet?',`Delete “${n.title}”?`,[
      {text:'Cancel',style:'cancel'},
      {text:'Delete',style:'destructive',onPress:async()=>{
        const db=await dbPromise; await db.runAsync('DELETE FROM notes WHERE id=?',n.id); await refresh();
      }}
    ]);
  }
  async function togglePin(n:Note) {
    const db=await dbPromise;
    await db.runAsync('UPDATE notes SET pinned=?,updated_at=? WHERE id=?',n.pinned?0:1,new Date().toISOString(),n.id);
    await refresh();
  }
  async function addFolder() {
    Alert.prompt?.('New folder','Enter a folder name',async (name)=>{
      const clean=(name||'').trim();
      if (!clean) return;
      try {
        const db=await dbPromise;
        await db.runAsync('INSERT INTO folders (id,name,created_at) VALUES (?,?,?)',makeId(),clean,new Date().toISOString());
        await refresh();
      } catch { Alert.alert('Folder exists','A folder with that name already exists.'); }
    });
    if (Platform.OS==='android') {
      Alert.alert('Create folder','Folder creation is currently available through the folder manager on iOS. On Android, use the default Personal and Work folders in this starter.');
    }
  }

  async function saveAISettings() {
    try {
      if (apiKey.trim()) await SecureStore.setItemAsync('trackii.ai.key',apiKey.trim());
      else await SecureStore.deleteItemAsync('trackii.ai.key');
      await SecureStore.setItemAsync('trackii.ai.endpoint',endpoint.trim());
      await SecureStore.setItemAsync('trackii.ai.model',model.trim());
      Alert.alert('Saved','AI connection settings saved securely on this device.');
    } catch { Alert.alert('Could not save','Secure storage is unavailable on this device.'); }
  }

  async function askAI() {
    if (!apiKey.trim()) { Alert.alert('AI key required','Add your provider API key in Settings → Online AI.'); return; }
    if (!aiPrompt.trim()) return;
    setAiBusy(true); setAiReply('');
    try {
      const response = await fetch(endpoint.trim(),{
        method:'POST',
        headers:{'Content-Type':'application/json','Authorization':`Bearer ${apiKey.trim()}`},
        body:JSON.stringify({
          model:model.trim(),
          messages:[
            {role:'system',content:'You are Haby, a concise personal notes assistant. Help organise ideas, summarise text, create checklists and improve writing. Do not claim to save or send anything.'},
            {role:'user',content:aiPrompt.trim()}
          ],
          temperature:0.5
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error?.message || `AI request failed (${response.status})`);
      const answer = data?.choices?.[0]?.message?.content;
      if (!answer) throw new Error('The AI provider returned an empty response.');
      setAiReply(typeof answer==='string'?answer:JSON.stringify(answer));
    } catch(e:any) {
      setAiReply(`Could not reach the AI service: ${e?.message || 'Unknown error'}\n\nCheck your internet connection, endpoint, model and API key in Settings.`);
    } finally { setAiBusy(false); }
  }

  async function exportBackup() {
    try {
      const db=await dbPromise;
      const data=await db.getAllAsync<Note>('SELECT * FROM notes');
      const content=JSON.stringify({app:'Haby',version:1,exportedAt:new Date().toISOString(),notes:data},null,2);
      const path=`${FileSystem.documentDirectory}trackii-backup-${Date.now()}.json`;
      await FileSystem.writeAsStringAsync(path,content);
      Alert.alert('Backup created',`Backup file saved inside Haby app storage:\n${path}`);
    } catch { Alert.alert('Backup failed','Haby could not create the backup file.'); }
  }

  const Header=({title:heading,sub}:{title:string;sub:string})=><View style={[s.header,{backgroundColor:darkMode?'#101827':'transparent'}]}>
    <View style={{flex:1}}><Text style={s.brand}>HABY</Text><Text style={[s.heading,{color:darkMode?'#F3F6FC':INK}]}>{heading}</Text><Text style={[s.sub,{color:darkMode?'#A7B4C8':MUTED}]}>{sub}</Text></View>
    <View style={s.avatar}><Text style={s.avatarText}>T</Text></View>
  </View>;

  function NoteCard({item}:{item:Note}) {
    return <Pressable onPress={()=>editNote(item)} onLongPress={()=>deleteNote(item)} style={[s.noteCard,{backgroundColor:darkMode?'#1B2738':item.color,borderColor:darkMode?'#34445B':'#E6EBF3'}]}>
      <View style={s.noteTop}><Text style={[s.noteTitle,{color:darkMode?'#F3F6FC':INK}]} numberOfLines={1}>{item.title}</Text>
        <Pressable hitSlop={10} onPress={()=>togglePin(item)}><Text style={{color:item.pinned?BLUE:MUTED,fontSize:18}}>{item.pinned?'◆':'◇'}</Text></Pressable>
      </View>
      <Text style={[s.noteBody,{color:darkMode?'#C1CCDB':'#59677E'}]} numberOfLines={4}>{item.body||'No text yet'}</Text>
      {!!item.media_uri&&<Text style={s.meta}>▧  {item.media_type==='video'?'Video attached':'Image attached'}</Text>}
      {!!item.reminder_at&&<Text style={s.meta}>◷  {item.reminder_at}</Text>}
      <Text style={s.noteDate}>{item.folder} · {new Date(item.updated_at).toLocaleDateString()}</Text>
    </Pressable>;
  }

  if (!ready) return <SafeAreaView style={s.safe}><ActivityIndicator color={BLUE} style={{marginTop:80}}/><Text style={s.loading}>Preparing your private notes...</Text></SafeAreaView>;
  if (!unlocked) return <SafeAreaView style={s.lockScreen}><StatusBar style="dark"/><View style={s.lockLogo}><Text style={s.lockLogoText}>T</Text></View><Text style={s.lockTitle}>Your space, protected.</Text><Text style={s.lockSub}>Unlock Haby to access your personal sheets.</Text><Pressable style={s.primaryButton} onPress={authenticate} disabled={authBusy}><Text style={s.primaryText}>{authBusy?'Waiting for authentication...':'Unlock with biometrics'}</Text></Pressable><Text style={s.lockFoot}>Your notes are stored locally on this device.</Text></SafeAreaView>;

  const theme = darkMode ? {bg:'#101827',surface:'#1B2738',surface2:'#243247',text:'#F3F6FC',muted:'#A7B4C8',border:'#34445B',soft:'#202F45',field:'#172235'} : {bg:BG,surface:'#FFFFFF',surface2:'#F6F8FC',text:INK,muted:MUTED,border:'#E8EDF5',soft:'#E8F0FF',field:'#F6F8FC'};

  return <SafeAreaView style={[s.safe,{backgroundColor:theme.bg}]}>
    <StatusBar style={darkMode?'light':'dark'}/>
    {tab==='Home'&&<>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{paddingBottom:112}}>
        <View style={[s.header,{paddingTop:18}]}>
          <View style={{flex:1}}>
            <Text style={[s.brand,{color:darkMode?'#B9A7FF':'#6D63C8'}]}>HABY · PERSONAL SPACE</Text>
            <Text style={[s.heading,{fontSize:25,color:theme.text}]}>Your day, in focus.</Text>
            <Text style={[s.sub,{color:theme.muted}]}>{new Date().toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'short'})} · Make room for what matters</Text><Text style={{fontSize:9,color:theme.muted,marginTop:4}}>made with love by VK &amp; His Companion &quot;AI&quot;</Text>
          </View>
          <Pressable onPress={()=>setTab('Sheets')} style={{width:46,height:46,borderRadius:23,backgroundColor:theme.surface,borderWidth:1,borderColor:theme.border,alignItems:'center',justifyContent:'center'}}>
            <Text style={{fontSize:22,color:theme.text}}>⌕</Text>
          </Pressable>
        </View>
        <View style={{marginHorizontal:20,marginTop:10,marginBottom:18,padding:20,minHeight:166,borderRadius:24,backgroundColor:darkMode?'#4B3C83':'#B9A7FF',overflow:'hidden',justifyContent:'space-between'}}>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'flex-start'}}>
            <View style={{flex:1,paddingRight:8}}>
              <Text style={{fontSize:10,fontWeight:'900',letterSpacing:1.5,color:darkMode?'#E7DEFF':'#43347A'}}>TODAY'S RESET</Text>
              <Text style={{fontSize:27,lineHeight:31,fontWeight:'900',letterSpacing:-0.8,color:darkMode?'#FFFFFF':'#17142B',marginTop:12}}>Small steps.{'\n'}Clear mind.</Text>
              <Text style={{fontSize:11,color:darkMode?'#E9E3FF':'#34295D',marginTop:9}}>Capture a thought. Complete one thing.</Text>
            </View>
            <View style={{width:94,height:94,borderRadius:32,backgroundColor:darkMode?'#7966B5':'#F5A94F',alignItems:'center',justifyContent:'center',transform:[{rotate:'-8deg'}]}}>
              <Text style={{fontSize:48,color:'#FFFFFF'}}>✦</Text>
            </View>
          </View>
          <Pressable onPress={newNote} style={{alignSelf:'flex-start',backgroundColor:darkMode?'#F4F0FF':'#211B3B',paddingHorizontal:15,paddingVertical:10,borderRadius:18,marginTop:14}}>
            <Text style={{fontSize:11,fontWeight:'900',color:darkMode?'#211B3B':'#FFFFFF'}}>＋ New note</Text>
          </Pressable>
        </View>
        <View style={{paddingHorizontal:20,marginBottom:23}}>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
            <Text style={[s.section,{color:theme.muted}]}>THIS WEEK</Text><Text style={{fontSize:10,color:theme.muted}}>Choose a day</Text>
          </View>
          <View style={{flexDirection:'row',justifyContent:'space-between',gap:5}}>
            {Array.from({length:7},(_,i)=>{const d=new Date();d.setDate(d.getDate()-d.getDay()+i);const key=dayKey(d);const selected=homeSelectedDate===key;return <Pressable key={key} onPress={()=>setHomeSelectedDate(key)} style={{flex:1,minHeight:67,borderRadius:18,borderWidth:1,borderColor:selected?(darkMode?'#B9A7FF':'#15131F'):theme.border,backgroundColor:selected?(darkMode?'#B9A7FF':'#15131F'):theme.surface,alignItems:'center',justifyContent:'center',gap:5}}>
              <Text style={{fontSize:10,color:selected?(darkMode?'#211B3B':'#FFFFFF'):theme.muted,fontWeight:'600'}}>{WEEKDAYS[d.getDay()]}</Text>
              <Text style={{fontSize:14,color:selected?(darkMode?'#211B3B':'#FFFFFF'):theme.text,fontWeight:'800'}}>{d.getDate()}</Text>
            </Pressable>;})}
          </View>
        </View>
        <View style={{paddingHorizontal:20}}>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
            <Text style={{fontSize:21,fontWeight:'900',letterSpacing:-0.5,color:theme.text}}>Your plan</Text>
            <Pressable onPress={()=>setTab('Habits')}><Text style={{fontSize:11,color:darkMode?'#B9A7FF':'#6D63C8',fontWeight:'800'}}>View habits →</Text></Pressable>
          </View>
          <View style={{flexDirection:'row',gap:10}}>
            <Pressable onPress={()=>setTab('Sheets')} style={{flex:1,minHeight:178,borderRadius:22,backgroundColor:darkMode?'#6B4B34':'#FFBD5D',padding:16,justifyContent:'space-between'}}>
              <View><View style={{alignSelf:'flex-start',backgroundColor:'rgba(255,255,255,0.42)',paddingHorizontal:10,paddingVertical:5,borderRadius:14}}><Text style={{fontSize:10,color:darkMode?'#FFF4E8':'#65401A',fontWeight:'800'}}>YOUR NOTES</Text></View>
                <Text style={{fontSize:22,fontWeight:'900',color:'#FFFFFF',marginTop:18}}>{notes.filter(n=>!n.archived).length} sheets</Text><Text style={{fontSize:11,color:darkMode?'#F8E8DC':'#67451F',marginTop:5}}>Thoughts saved locally</Text></View>
              <Text style={{fontSize:28,color:darkMode?'#FFFFFF':'#5A3713'}}>▤</Text>
            </Pressable>
            <Pressable onPress={()=>setTab('Habits')} style={{flex:1,minHeight:178,borderRadius:22,backgroundColor:darkMode?'#334E68':'#A9CCFF',padding:16,justifyContent:'space-between'}}>
              <View><View style={{alignSelf:'flex-start',backgroundColor:'rgba(255,255,255,0.48)',paddingHorizontal:10,paddingVertical:5,borderRadius:14}}><Text style={{fontSize:10,color:darkMode?'#FFFFFF':'#294466',fontWeight:'800'}}>HABIT TRACKER</Text></View>
                <Text style={{fontSize:22,fontWeight:'900',color:darkMode?'#FFFFFF':'#172B45',marginTop:18}}>{habits.length} habits</Text><Text style={{fontSize:11,color:darkMode?'#D9E8F6':'#355477',marginTop:5}}>{habitLogs.filter(x=>x.completed_date===homeSelectedDate).length} done on selected day</Text></View>
              <Text style={{fontSize:28,color:darkMode?'#FFFFFF':'#355477'}}>✓</Text>
            </Pressable>
          </View>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginTop:24,marginBottom:12}}>
            <Text style={{fontSize:19,fontWeight:'900',color:theme.text}}>Recent sheets</Text>
            <Pressable onPress={()=>setTab('Sheets')}><Text style={{fontSize:11,color:darkMode?'#B9A7FF':'#6D63C8',fontWeight:'800'}}>See all →</Text></Pressable>
          </View>
          {notes.filter(n=>!n.archived).slice(0,3).map(n=><View key={n.id} style={{marginBottom:10}}><NoteCard item={n}/></View>)}
          {notes.filter(n=>!n.archived).length===0&&<Text style={[s.empty,{color:theme.muted}]}>Your first note is waiting. Tap the button above to create it.</Text>}
        </View>
      </ScrollView>
      <Pressable onPress={newNote} style={[s.fab,{backgroundColor:darkMode?'#8E7BD2':BLUE}]}><Text style={s.fabText}>＋</Text></Pressable>
    </>}
    {tab==='Sheets'&&<>
      <Header title="All sheets." sub="Your notes, organised your way"/>
      <View style={[s.search,{backgroundColor:darkMode?'#1B2738':'#FFFFFF',borderColor:theme.border}]}><Text style={{fontSize:18,color:MUTED}}>⌕</Text><TextInput value={search} onChangeText={setSearch} placeholder="Search sheets" placeholderTextColor="#9AA6B8" style={[s.searchInput,{color:theme.text}]}/></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filters}>
        {['All',...folders].map(f=><Pressable key={f} onPress={()=>setFolderFilter(f)} style={[s.filter,{backgroundColor:folderFilter===f?BLUE:'#FFFFFF'}]}><Text style={{color:folderFilter===f?'#FFFFFF':MUTED,fontSize:12,fontWeight:'700'}}>{f}</Text></Pressable>)}
      </ScrollView>
      <FlatList data={visibleNotes} keyExtractor={n=>n.id} renderItem={({item})=><NoteCard item={item}/>} contentContainerStyle={{paddingHorizontal:20,paddingBottom:110,gap:12}} ListEmptyComponent={<Text style={s.empty}>No sheets found.</Text>}/>
      <Pressable onPress={newNote} style={s.fab}><Text style={s.fabText}>＋</Text></Pressable>
    </>}
    {tab==='Habits'&&<>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{paddingBottom:120}}>
        <View style={[s.header,{paddingTop:18}]}>
          <View style={{flex:1}}>
            <Text style={{fontSize:10,fontWeight:'900',letterSpacing:1.5,color:darkMode?'#B9A7FF':'#7062C8'}}>HABY · HABIT SPACE</Text>
            <Text style={[s.heading,{fontSize:26,color:theme.text,marginTop:5}]}>Build a better you.</Text>
            <Text style={[s.sub,{color:theme.muted}]}>Little by little, day by day.</Text>
          </View>
          <Pressable onPress={openNewHabit} style={{width:44,height:44,borderRadius:15,backgroundColor:darkMode?'#44366E':'#EEE9FF',alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:25,color:darkMode?'#E8DEFF':'#6958C7'}}>＋</Text></Pressable>
        </View>
        <View style={{marginHorizontal:20,marginTop:10,padding:20,borderRadius:24,backgroundColor:darkMode?'#30264D':'#EDE8FF'}}>
          <Text style={{fontSize:10,fontWeight:'900',letterSpacing:1.5,color:darkMode?'#CFC0FF':'#7566C5'}}>YOUR DAILY PROMISE</Text>
          <Text style={{fontSize:25,lineHeight:31,fontWeight:'900',color:darkMode?'#FFFFFF':'#211A3C',marginTop:10}}>The best time to{'\n'}start is now.</Text>
          <Text style={{fontSize:12,color:darkMode?'#D5CFF0':'#625A7D',marginTop:8}}>Every small action is a vote for the person you want to become.</Text>
          <View style={{flexDirection:'row',justifyContent:'space-between',marginTop:19}}>
            {[{v:habits.length,l:'Active habits'},{v:habitLogs.filter(x=>x.completed_date===dayKey(new Date())).length,l:'Done today'},{v:habits.length?Math.round(habitLogs.filter(x=>x.completed_date===dayKey(new Date())).length/habits.length*100)+'%':'0%',l:'Daily progress'}].map(x=><View key={x.l}><Text style={{fontSize:23,fontWeight:'900',color:darkMode?'#FFFFFF':'#5946B2'}}>{x.v}</Text><Text style={{fontSize:10,color:darkMode?'#CFC0FF':'#7566A5'}}>{x.l}</Text></View>)}
          </View>
        </View>
        <View style={{paddingHorizontal:20,marginTop:23}}>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12}}><Text style={{fontSize:19,fontWeight:'900',color:theme.text}}>Your week</Text><Text style={{fontSize:10,color:theme.muted}}>Tap a day to track</Text></View>
          <View style={{flexDirection:'row',justifyContent:'space-between',gap:5}}>
            {Array.from({length:7},(_,i)=>{const d=new Date();d.setDate(d.getDate()-d.getDay()+i);const key=dayKey(d);const selected=homeSelectedDate===key;const done=habitLogs.filter(x=>x.completed_date===key).length;return <Pressable key={key} onPress={()=>setHomeSelectedDate(key)} style={{flex:1,minHeight:67,borderRadius:16,borderWidth:1,borderColor:selected?'#7865C4':theme.border,backgroundColor:selected?(darkMode?'#7865C4':'#6D5ACB'):theme.surface,alignItems:'center',justifyContent:'center',gap:4}}><Text style={{fontSize:10,fontWeight:'700',color:selected?'#FFFFFF':theme.muted}}>{WEEKDAYS[d.getDay()]}</Text><Text style={{fontSize:15,fontWeight:'900',color:selected?'#FFFFFF':theme.text}}>{d.getDate()}</Text><View style={{width:5,height:5,borderRadius:3,backgroundColor:done>0?(selected?'#FFFFFF':'#8C79E8'):'transparent'}}/></Pressable>;})}
          </View>
        </View>
        <View style={{paddingHorizontal:20,marginTop:24}}>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12}}><View><Text style={{fontSize:20,fontWeight:'900',color:theme.text}}>Your habits</Text><Text style={{fontSize:11,color:theme.muted,marginTop:3}}>{homeSelectedDate===dayKey(new Date())?'Keep your promises to yourself':'Selected · '+homeSelectedDate}</Text></View><Pressable onPress={openNewHabit}><Text style={{fontSize:11,fontWeight:'900',color:darkMode?'#B9A7FF':'#6D5ACB'}}>＋ Add new</Text></Pressable></View>
          {habits.length===0?<View style={{backgroundColor:theme.surface,borderWidth:1,borderColor:theme.border,borderRadius:22,padding:18,gap:12}}>
            <Text style={{fontSize:17,fontWeight:'900',color:theme.text}}>Choose your first habit</Text><Text style={{fontSize:12,color:theme.muted,lineHeight:18}}>Start with a small routine. Pick one below or create your own.</Text>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:9}}>{['Reading','Exercise','Meditation','Drink water','Journaling','Study'].map((name,i)=><Pressable key={name} onPress={()=>{setHabitName(name);setHabitDays(['Mon','Tue','Wed','Thu','Fri','Sat','Sun']);setHabitModal(true);}} style={{width:'47%',minHeight:78,borderRadius:16,backgroundColor:[darkMode?'#263B52':'#EAF3FF',darkMode?'#493653':'#FCEEF5',darkMode?'#3D355E':'#F0EDFF',darkMode?'#284B48':'#E9F8F4',darkMode?'#4C3E2C':'#FFF4DF',darkMode?'#263B52':'#EAF3FF'][i],padding:12,justifyContent:'space-between'}}><Text style={{fontSize:22}}>{['📚','🏃','🧘','💧','✍️','🎯'][i]}</Text><Text style={{fontSize:12,fontWeight:'800',color:theme.text}}>{name}</Text></Pressable>)}</View>
            <Pressable onPress={openNewHabit} style={{backgroundColor:'#6D5ACB',padding:14,borderRadius:15,alignItems:'center'}}><Text style={{color:'#FFFFFF',fontWeight:'900'}}>Create my own habit</Text></Pressable>
          </View>:habits.map((h,index)=>{
            const days=JSON.parse(h.days) as string[];const completed=habitLogs.filter(x=>x.habit_id===h.id);const selectedDateDone=completed.some(x=>x.completed_date===homeSelectedDate);const selectedDayLabel=WEEKDAYS[new Date(homeSelectedDate+'T12:00:00').getDay()];const scheduled=days.includes(selectedDayLabel);const thisWeek=completed.filter(x=>{const d=new Date(x.completed_date+'T12:00:00');const now=new Date();const start=new Date(now);start.setDate(now.getDate()-now.getDay());return d>=start;}).length;const feedback=completed.find(x=>x.completed_date===homeSelectedDate)?.feedback;
            return <View key={h.id} style={{backgroundColor:theme.surface,borderWidth:1,borderColor:theme.border,borderRadius:22,padding:15,marginBottom:12}}>
              <View style={{flexDirection:'row',alignItems:'center',gap:12}}><View style={{width:48,height:48,borderRadius:16,backgroundColor:darkMode?'#382E56':['#F0ECFF','#EAF3FF','#FFF3E3','#E9F8F4'][index%4],alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:23}}>{/read|book/i.test(h.name)?'📚':/run|walk|exercise|workout/i.test(h.name)?'🏃':/meditat|breath|yoga/i.test(h.name)?'🧘':/water/i.test(h.name)?'💧':/write|journal/i.test(h.name)?'✍️':'✦'}</Text></View><View style={{flex:1}}><Text style={{fontSize:15,fontWeight:'900',color:theme.text}}>{h.name}</Text><Text style={{fontSize:10,color:theme.muted,marginTop:3}}>This week · {thisWeek} completed</Text></View><Pressable onPress={()=>deleteHabit(h)} hitSlop={10}><Text style={{fontSize:20,color:theme.muted}}>···</Text></Pressable></View>
              <View style={{flexDirection:'row',justifyContent:'space-between',marginTop:16,marginBottom:8}}><Text style={{fontSize:10,fontWeight:'800',color:theme.muted}}>WEEKLY ROUTINE</Text><Text style={{fontSize:10,fontWeight:'800',color:'#7865C4'}}>{thisWeek}/{days.length} days</Text></View>
              <View style={{flexDirection:'row',justifyContent:'space-between',gap:5}}>{Array.from({length:7},(_,i)=>{const d=new Date();d.setDate(d.getDate()-d.getDay()+i);const date=dayKey(d);const label=WEEKDAYS[d.getDay()];const done=completed.some(x=>x.completed_date===date);const active=days.includes(label);return <Pressable key={date} disabled={!active} onPress={()=>{setHomeSelectedDate(date);if(done)openCompletion(h,date);else openCompletion(h,date);}} style={{flex:1,alignItems:'center',gap:5,opacity:active?1:0.3}}><Text style={{fontSize:9,color:theme.muted,fontWeight:'700'}}>{label}</Text><View style={{width:31,height:31,borderRadius:11,alignItems:'center',justifyContent:'center',backgroundColor:done?'#7865C4':theme.surface2,borderWidth:1,borderColor:theme.border}}><Text style={{fontSize:11,fontWeight:'900',color:done?'#FFFFFF':theme.text}}>{done?'✓':d.getDate()}</Text></View></Pressable>;})}</View>
              <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginTop:14,paddingTop:12,borderTopWidth:1,borderTopColor:theme.border}}><View style={{flex:1}}><Text style={{fontSize:11,fontWeight:'800',color:theme.text}}>{selectedDateDone?'Completed ✓':scheduled?'Ready for this day':'Rest day'}</Text>{feedback?<Text numberOfLines={1} style={{fontSize:10,color:theme.muted,marginTop:3}}>“{feedback}”</Text>:<Text style={{fontSize:10,color:theme.muted,marginTop:3}}>{scheduled?'Tap to log your progress':'Not scheduled today'}</Text>}</View>{scheduled&&<Pressable onPress={()=>openCompletion(h,homeSelectedDate)} style={{backgroundColor:'#6D5ACB',paddingHorizontal:13,paddingVertical:9,borderRadius:13}}><Text style={{fontSize:10,fontWeight:'900',color:'#FFFFFF'}}>{selectedDateDone?'Edit log':'Mark done'}</Text></Pressable>}</View>
            </View>;
          })}
        </View>
        {habits.length>0&&<View style={{marginHorizontal:20,marginTop:8,backgroundColor:darkMode?'#29223E':'#F1EDFF',borderRadius:21,padding:17}}><Text style={{fontSize:10,fontWeight:'900',letterSpacing:1.3,color:darkMode?'#CFC0FF':'#7868C8'}}>A LITTLE REMINDER</Text><Text style={{fontSize:16,fontWeight:'900',color:theme.text,marginTop:7}}>Progress, not perfection.</Text><Text style={{fontSize:11,color:theme.muted,marginTop:4,lineHeight:17}}>Missed a day? That's okay. Your next small step is what counts.</Text></View>}
      </ScrollView>
    </>}
    {tab==='Schedule'&&<>
      <Header title="Make time." sub="Reminders linked to your sheets"/>
      <FlatList data={notes.filter(n=>!n.archived&&n.reminder_at)} keyExtractor={n=>n.id} contentContainerStyle={{padding:20,paddingBottom:110,gap:12}} renderItem={({item})=><Pressable onPress={()=>editNote(item)} style={[s.scheduleCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={s.scheduleDate}>◷  {item.reminder_at}</Text><Text style={[s.cardTitle,{color:darkMode?'#F3F6FC':INK}]}>{item.title}</Text><Text style={s.cardBody} numberOfLines={2}>{item.body}</Text></Pressable>} ListEmptyComponent={<View style={[s.emptyPanel,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={[s.cardTitle,{color:darkMode?'#F3F6FC':INK}]}>Nothing scheduled yet</Text><Text style={[s.cardBody,{color:darkMode?'#A7B4C8':MUTED}]}>Add a reminder to any sheet and Haby can notify you at the right time.</Text><Pressable style={s.primaryButton} onPress={newNote}><Text style={s.primaryText}>＋ Create a reminder</Text></Pressable></View>}/>
    </>}
    {tab==='AI'&&<>
      <Header title="A little clarity." sub="Your online writing companion"/>
      <ScrollView contentContainerStyle={{padding:20,paddingBottom:110}}>
        <View style={s.aiBadge}><Text style={s.aiBadgeText}>✦  HABY AI</Text></View>
        <View style={[s.aiCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={[s.cardTitle,{color:darkMode?'#F3F6FC':INK}]}>What are you thinking about?</Text><Text style={[s.cardBody,{color:darkMode?'#A7B4C8':MUTED}]}>Summarise notes, organise ideas, create checklists or improve a draft.</Text>
          <TextInput multiline value={aiPrompt} onChangeText={setAiPrompt} placeholder="Paste a note or write a request..." style={s.aiInput}/>
          <Pressable style={s.primaryButton} onPress={askAI} disabled={aiBusy}><Text style={s.primaryText}>{aiBusy?'Thinking...':'Ask Haby AI  →'}</Text></Pressable>
        </View>
        {!!aiReply&&<View style={[s.replyCard,{backgroundColor:darkMode?'#203451':'#EAF2FF'}]}><Text style={s.section}>AI RESPONSE</Text><Text selectable style={s.replyText}>{aiReply}</Text></View>}
        <Text style={s.smallPrint}>Online AI sends the text you submit to your selected AI provider. Do not submit passwords, financial secrets or other sensitive information.</Text>
      </ScrollView>
    </>}
    {tab==='Settings'&&<>
      <Header title="Your Haby." sub="Privacy, preferences and AI connection"/>
      <ScrollView contentContainerStyle={{padding:20,paddingBottom:110,gap:14}}>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={[s.section,{color:theme.muted}]}>APPEARANCE</Text><View style={s.settingRow}><View style={{flex:1}}><Text style={[s.settingLabel,{color:theme.text}]}>Dark mode</Text><Text style={{fontSize:10,color:theme.muted,marginTop:4}}>Use a darker interface across Haby</Text></View><Pressable onPress={toggleTheme} style={{backgroundColor:darkMode?BLUE:'#E6ECF5',borderRadius:20,paddingHorizontal:14,paddingVertical:8}}><Text style={{fontSize:11,fontWeight:'900',color:darkMode?'#FFFFFF':'#52627A'}}>{darkMode?'ON':'OFF'}</Text></Pressable></View><View style={{flexDirection:'row',gap:8,marginTop:12}}><Pressable onPress={()=>{setDarkMode(false);SecureStore.setItemAsync('trackii.theme','light').catch(()=>{});}} style={{flex:1,padding:12,borderRadius:12,backgroundColor:!darkMode?BLUE:theme.surface2,alignItems:'center'}}><Text style={{color:!darkMode?'#FFFFFF':theme.text,fontWeight:'800'}}>☀ Light</Text></Pressable><Pressable onPress={()=>{setDarkMode(true);SecureStore.setItemAsync('trackii.theme','dark').catch(()=>{});}} style={{flex:1,padding:12,borderRadius:12,backgroundColor:darkMode?BLUE:theme.surface2,alignItems:'center'}}><Text style={{color:darkMode?'#FFFFFF':theme.text,fontWeight:'800'}}>☾ Dark</Text></Pressable></View></View>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={s.section}>PRIVACY & STORAGE</Text><View style={s.settingRow}><Text style={s.settingLabel}>Storage</Text><Text style={s.settingValue}>Local SQLite</Text></View><View style={s.settingRow}><Text style={s.settingLabel}>App lock</Text><Text style={s.settingValue}>Biometric</Text></View><View style={s.settingRow}><Text style={s.settingLabel}>Sheets</Text><Text style={s.settingValue}>{notes.length}</Text></View><Pressable style={s.outlineButton} onPress={exportBackup}><Text style={s.outlineText}>Export notes backup (JSON)</Text></Pressable></View>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={s.section}>ONLINE AI CONNECTION</Text><Text style={s.fieldLabel}>API endpoint</Text><TextInput value={endpoint} onChangeText={setEndpoint} autoCapitalize="none" style={s.field} placeholder="https://api.openai.com/v1/chat/completions"/><Text style={s.fieldLabel}>Model</Text><TextInput value={model} onChangeText={setModel} autoCapitalize="none" style={s.field} placeholder="gpt-4o-mini"/><Text style={s.fieldLabel}>API key</Text><TextInput value={apiKey} onChangeText={setApiKey} secureTextEntry autoCapitalize="none" style={s.field} placeholder="Paste your provider API key"/><Pressable style={s.primaryButton} onPress={saveAISettings}><Text style={s.primaryText}>Save AI connection</Text></Pressable><Text style={s.smallPrint}>The API key is stored using the device secure storage. For a personal build this is convenient, but a key embedded in a mobile app is not as secure as a private server proxy. Use a restricted key and set provider spending limits.</Text></View>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={s.section}>ABOUT</Text><Text style={s.settingValue}>Haby · Version 1.0.0</Text><Text style={s.smallPrint}>Local-first personal notes. No account or cloud sync is configured.</Text></View>
      </ScrollView>
    </>}
    <View style={[s.tabBar,{backgroundColor:theme.surface,borderColor:theme.border}]}>
      {(['Home','Sheets','Habits','Schedule','AI','Settings'] as Tab[]).map((t,i)=><Pressable key={t} onPress={()=>setTab(t)} style={s.tab}><Text style={[s.tabIcon,{color:tab===t?BLUE:MUTED}]}>{['⌂','▤','✓','◷','✦','⚙'][i]}</Text><Text style={[s.tabText,{color:tab===t?BLUE:MUTED,fontWeight:tab===t?'800':'500'}]}>{t}</Text></Pressable>)}
    </View>

    <Modal visible={habitModal} animationType="slide" onRequestClose={()=>setHabitModal(false)}>
      <SafeAreaView style={s.modalSafe}><View style={s.editorHeader}><Pressable onPress={()=>setHabitModal(false)}><Text style={s.cancel}>Cancel</Text></Pressable><Text style={s.editorTitle}>New habit</Text><Pressable onPress={saveHabit}><Text style={s.save}>Save</Text></Pressable></View><ScrollView contentContainerStyle={{padding:22}}><Text style={s.section}>HABIT NAME</Text><TextInput value={habitName} onChangeText={setHabitName} placeholder="e.g. Read for 20 minutes" style={s.field}/><Text style={[s.section,{marginTop:24}]}>FOLLOW THESE DAYS</Text><Text style={s.smallPrint}>Select every day you want this habit to appear in your routine.</Text><View style={{flexDirection:'row',flexWrap:'wrap',gap:8,marginTop:14}}>{WEEKDAYS.map(d=>{const selected=habitDays.includes(d);return <Pressable key={d} onPress={()=>setHabitDays(old=>selected?old.filter(x=>x!==d):WEEKDAYS.filter(x=>x===d||old.includes(x)))} style={[s.filter,{backgroundColor:selected?BLUE:'#F2F5FA',paddingHorizontal:16,paddingVertical:13}]}><Text style={{color:selected?'#FFFFFF':MUTED,fontWeight:'800'}}>{d}</Text></Pressable>;})}</View></ScrollView></SafeAreaView>
    </Modal>
    <Modal visible={completionModal} animationType="slide" transparent onRequestClose={()=>setCompletionModal(false)}>
      <View style={{flex:1,backgroundColor:'rgba(15,23,42,0.35)',justifyContent:'flex-end'}}><View style={{backgroundColor:darkMode?'#1B2738':'#FFFFFF',borderTopLeftRadius:24,borderTopRightRadius:24,padding:22,paddingBottom:34}}><View style={s.editorHeader}><Text style={s.editorTitle}>Mark completed</Text><Pressable onPress={()=>setCompletionModal(false)}><Text style={s.cancel}>Close</Text></Pressable></View><Text style={[s.cardTitle,{marginTop:14}]}>{completionHabit?.name}</Text><Text style={[s.cardBody,{color:darkMode?'#A7B4C8':MUTED}]}>{completionDate}</Text><Text style={[s.section,{marginTop:20}]}>FEEDBACK (OPTIONAL)</Text><TextInput value={completionFeedback} onChangeText={setCompletionFeedback} placeholder="How did it go? Add a note if you like..." multiline style={[s.aiInput,{minHeight:90}]}/><Pressable style={s.primaryButton} onPress={saveCompletion}><Text style={s.primaryText}>Save completed day</Text></Pressable></View></View>
    </Modal>
    <Modal visible={editorOpen} animationType="slide" onRequestClose={()=>setEditorOpen(false)}>
      <SafeAreaView style={s.modalSafe}><KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS==='ios'?'padding':undefined}>
        <View style={s.editorHeader}><Pressable onPress={()=>setEditorOpen(false)}><Text style={s.cancel}>Cancel</Text></Pressable><Text style={s.editorTitle}>{editing?'Edit sheet':'New sheet'}</Text><Pressable onPress={saveNote}><Text style={s.save}>Save</Text></Pressable></View>
        <ScrollView contentContainerStyle={{padding:22,paddingBottom:60}}>
          <TextInput value={title} onChangeText={setTitle} placeholder="Give this sheet a title" placeholderTextColor="#A0AABB" style={s.titleInput}/>
          <TextInput value={body} onChangeText={setBody} placeholder="Start writing..." placeholderTextColor="#A0AABB" multiline textAlignVertical="top" style={s.bodyInput}/>
          <Text style={s.section}>FOLDER</Text><View style={s.wrapRow}>{folders.map(f=><Pressable key={f} onPress={()=>setFolder(f)} style={[s.filter,{backgroundColor:folder===f?BLUE:'#F2F5FA'}]}><Text style={{color:folder===f?'#FFF':MUTED,fontWeight:'700'}}>{f}</Text></Pressable>)}</View>
          <Text style={[s.section,{marginTop:22}]}>BACKGROUND</Text><View style={s.colorRow}>{PALETTE.map(c=><Pressable key={c} onPress={()=>setColor(c)} style={[s.colorDot,{backgroundColor:c,borderColor:color===c?BLUE:'#DDE4EF',borderWidth:color===c?3:1}]}/>)}</View>
          <Text style={s.section}>ATTACHMENTS</Text><View style={s.wrapRow}><Pressable style={s.mediaButton} onPress={()=>chooseMedia('image')}><Text style={s.mediaText}>＋ Image</Text></Pressable><Pressable style={s.mediaButton} onPress={()=>chooseMedia('video')}><Text style={s.mediaText}>＋ Video</Text></Pressable>{!!mediaUri&&<Text style={s.meta}>{mediaType} attached</Text>}</View>
          <Text style={[s.section,{marginTop:22}]}>REMINDER · YYYY-MM-DDTHH:mm</Text><TextInput value={reminder} onChangeText={setReminder} placeholder="2026-12-01T09:30" placeholderTextColor="#A0AABB" style={s.field}/>
          {editing&&<Pressable onPress={()=>{setEditorOpen(false);deleteNote(editing);}} style={{marginTop:28}}><Text style={{color:'#D04444',fontWeight:'800'}}>Delete this sheet</Text></Pressable>}
        </ScrollView>
      </KeyboardAvoidingView></SafeAreaView>
    </Modal>
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider><AppInner/></SafeAreaProvider>;
}

const s=StyleSheet.create({
  safe:{flex:1,backgroundColor:BG},modalSafe:{flex:1,backgroundColor:'#FFFFFF'},
  header:{paddingHorizontal:22,paddingTop:16,paddingBottom:16,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
  brand:{fontSize:10,fontWeight:'900',letterSpacing:3,color:BLUE,marginBottom:10},heading:{fontSize:29,fontWeight:'900',letterSpacing:-1,color:INK},sub:{fontSize:12,color:MUTED,marginTop:5},
  avatar:{width:42,height:42,borderRadius:15,backgroundColor:'#E5EEFF',alignItems:'center',justifyContent:'center'},avatarText:{fontWeight:'900',fontSize:17,color:BLUE},
  hero:{marginHorizontal:20,marginBottom:20,padding:22,borderRadius:22,backgroundColor:'#E8F0FF'},heroEyebrow:{fontSize:9,fontWeight:'900',letterSpacing:1.6,color:BLUE},heroTitle:{fontSize:28,fontWeight:'900',lineHeight:32,color:INK,marginTop:14},heroText:{fontSize:11,color:MUTED,marginTop:12},
  sectionRow:{paddingHorizontal:22,flexDirection:'row',justifyContent:'space-between',marginBottom:12},section:{fontSize:10,fontWeight:'900',letterSpacing:1.5,color:MUTED},link:{fontSize:12,color:BLUE,fontWeight:'800'},
  search:{marginHorizontal:20,marginBottom:12,height:46,borderRadius:14,backgroundColor:'#FFFFFF',borderWidth:1,borderColor:'#E8EDF5',flexDirection:'row',alignItems:'center',paddingHorizontal:14,gap:9},searchInput:{flex:1,color:INK,fontSize:13},
  filters:{paddingHorizontal:20,paddingBottom:12,gap:8,alignItems:'center'},filter:{paddingHorizontal:14,paddingVertical:9,borderRadius:20,backgroundColor:'#FFFFFF'},
  noteCard:{borderRadius:18,padding:16,borderWidth:1,borderColor:'#E6EBF3',marginBottom:1},noteTop:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:8},noteTitle:{fontSize:15,fontWeight:'900',color:INK,flex:1},noteBody:{fontSize:12,color:'#59677E',lineHeight:19,marginTop:11},noteDate:{fontSize:10,color:'#8A97AA',marginTop:12},meta:{fontSize:10,color:BLUE,marginTop:8},
  fab:{position:'absolute',right:22,bottom:91,width:58,height:58,borderRadius:20,backgroundColor:BLUE,alignItems:'center',justifyContent:'center',elevation:5},fabText:{fontSize:32,color:'#FFFFFF',fontWeight:'300',marginTop:-3},
  tabBar:{position:'absolute',bottom:0,left:0,right:0,backgroundColor:'#FFFFFF',borderTopWidth:1,borderColor:'#E9EEF5',height:76,flexDirection:'row',justifyContent:'space-around',paddingTop:9},tab:{alignItems:'center',flex:1,gap:4},tabIcon:{fontSize:19},tabText:{fontSize:9},
  empty:{color:MUTED,textAlign:'center',marginTop:35,paddingHorizontal:30,lineHeight:20},scheduleCard:{backgroundColor:'#FFFFFF',padding:18,borderRadius:18,borderWidth:1,borderColor:'#E8EDF5'},scheduleDate:{fontSize:11,color:BLUE,fontWeight:'800',marginBottom:10},cardTitle:{fontSize:16,fontWeight:'900',color:INK},cardBody:{fontSize:13,color:MUTED,lineHeight:20,marginTop:7},emptyPanel:{backgroundColor:'#FFFFFF',padding:22,borderRadius:18,borderWidth:1,borderColor:'#E8EDF5'},
  primaryButton:{backgroundColor:BLUE,borderRadius:14,padding:15,alignItems:'center',marginTop:14},primaryText:{color:'#FFFFFF',fontWeight:'900',fontSize:13},
  aiBadge:{alignSelf:'flex-start',backgroundColor:'#E8F0FF',paddingHorizontal:12,paddingVertical:8,borderRadius:30,marginBottom:14},aiBadgeText:{fontSize:9,fontWeight:'900',letterSpacing:1,color:BLUE},aiCard:{backgroundColor:'#FFFFFF',borderRadius:20,padding:18,borderWidth:1,borderColor:'#E8EDF5'},aiInput:{minHeight:125,textAlignVertical:'top',backgroundColor:'#F6F8FC',borderRadius:13,padding:13,marginTop:16,color:INK},replyCard:{backgroundColor:'#EAF2FF',borderRadius:18,padding:18,marginTop:14},replyText:{fontSize:13,color:INK,lineHeight:21,marginTop:12},smallPrint:{fontSize:10,color:'#8B98AA',lineHeight:16,marginTop:12},
  settingsCard:{backgroundColor:'#FFFFFF',borderRadius:18,padding:18,borderWidth:1,borderColor:'#E8EDF5'},settingRow:{paddingVertical:13,borderBottomWidth:1,borderBottomColor:'#F0F2F6',flexDirection:'row',justifyContent:'space-between'},settingLabel:{fontSize:12,color:INK,fontWeight:'700'},settingValue:{fontSize:12,color:MUTED},outlineButton:{borderWidth:1,borderColor:'#D7E3F7',borderRadius:12,padding:12,alignItems:'center',marginTop:14},outlineText:{fontSize:12,color:BLUE,fontWeight:'800'},
  fieldLabel:{fontSize:11,color:MUTED,fontWeight:'800',marginTop:13,marginBottom:6},field:{borderWidth:1,borderColor:'#E4EAF3',borderRadius:12,padding:12,color:INK,fontSize:12},loading:{textAlign:'center',color:MUTED,marginTop:12},
  lockScreen:{flex:1,backgroundColor:BG,alignItems:'center',justifyContent:'center',padding:30},lockLogo:{width:72,height:72,borderRadius:24,backgroundColor:'#E5EEFF',alignItems:'center',justifyContent:'center'},lockLogoText:{fontSize:34,fontWeight:'900',color:BLUE},lockTitle:{fontSize:25,fontWeight:'900',color:INK,marginTop:24},lockSub:{fontSize:13,color:MUTED,textAlign:'center',marginTop:8,lineHeight:20},lockFoot:{fontSize:10,color:MUTED,marginTop:22},
  editorHeader:{height:58,paddingHorizontal:20,flexDirection:'row',alignItems:'center',justifyContent:'space-between',borderBottomWidth:1,borderBottomColor:'#EEF1F6'},cancel:{fontSize:14,color:MUTED},save:{fontSize:14,color:BLUE,fontWeight:'900'},editorTitle:{fontSize:15,fontWeight:'900',color:INK},titleInput:{fontSize:25,fontWeight:'900',color:INK,paddingVertical:14},bodyInput:{fontSize:15,color:INK,minHeight:190,lineHeight:24,paddingTop:8},
  colorRow:{flexDirection:'row',gap:12,marginTop:14,marginBottom:24},colorDot:{width:34,height:34,borderRadius:12},wrapRow:{flexDirection:'row',flexWrap:'wrap',gap:9,marginTop:12},mediaButton:{paddingHorizontal:15,paddingVertical:12,borderRadius:12,backgroundColor:'#EFF4FC'},mediaText:{fontSize:12,color:BLUE,fontWeight:'800'}
});
