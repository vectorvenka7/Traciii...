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

const BLUE = '#EB1B09';
const INK = '#020202';
const MUTED = '#777174';
const BG = '#DBD7DA';
const PALETTE = ['#FFFFFF','#DBD7DA','#F3E8E7','#E8D8D6','#F4E9E8','#F0EDEE'];
const DB_NAME = 'trackii.db';
type Tab = 'Home'|'Notes'|'Calendar'|'Challenges'|'Profile';
type Habit = {id:string; name:string; days:string; created_at:string; duration_days:number};
type HabitLog = {id:string; habit_id:string; completed_date:string; feedback:string|null};
const WEEKDAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const dayKey = (d:Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
type Note = {
  id:string; title:string; body:string; folder:string; color:string;
  created_at:string; updated_at:string; pinned:number; archived:number;
  media_uri:string|null; media_type:string|null; reminder_at:string|null;
};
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
      created_at TEXT NOT NULL,
      duration_days INTEGER NOT NULL DEFAULT 100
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
  const habitColumns=await db.getAllAsync<{name:string}>('PRAGMA table_info(habits)');
  if (!habitColumns.some(column=>column.name==='duration_days')) {
    await db.execAsync('ALTER TABLE habits ADD COLUMN duration_days INTEGER NOT NULL DEFAULT 100');
  }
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
const percentWidth = (value:number): `${number}%` => `${Math.max(0,Math.min(100,value))}%`;
const validDate = (s:string) => {
  const d = new Date(s);
  return !Number.isNaN(d.getTime()) && d.getTime() > Date.now();
};
const scheduledTarget = (startDate:string, days:string[], duration:number) => {
  const start=new Date(startDate+'T12:00:00');
  if (Number.isNaN(start.getTime())) return Math.max(1,duration);
  let count=0;
  for (let i=0;i<duration;i++) { const d=new Date(start); d.setDate(start.getDate()+i); if (days.includes(WEEKDAYS[d.getDay()])) count++; }
  return Math.max(1,count);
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
  const [darkMode,setDarkMode] = useState(false);
  const [homeSelectedDate,setHomeSelectedDate] = useState(dayKey(new Date()));
  const [calendarMonth,setCalendarMonth] = useState(new Date(new Date().getFullYear(),new Date().getMonth(),1));
  const [habits,setHabits] = useState<Habit[]>([]);
  const [habitLogs,setHabitLogs] = useState<HabitLog[]>([]);
  const [habitModal,setHabitModal] = useState(false);
  const [habitName,setHabitName] = useState('');
  const [challengeDuration,setChallengeDuration] = useState<100|200|365>(100);
  const [habitDays,setHabitDays] = useState<string[]>(['Mon','Tue','Wed','Thu','Fri','Sat','Sun']);
  const [completionHabit,setCompletionHabit] = useState<Habit|null>(null);
  const [completionDate,setCompletionDate] = useState(dayKey(new Date()));
  const [completionFeedback,setCompletionFeedback] = useState('');
  const [completionModal,setCompletionModal] = useState(false);
  const [folderModal,setFolderModal] = useState(false);
  const [folderName,setFolderName] = useState('');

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

  function openNewHabit() { setHabitName(''); setHabitDays(['Mon','Tue','Wed','Thu','Fri','Sat','Sun']); setChallengeDuration(100); setHabitModal(true); }
  async function saveHabit() {
    if (!habitName.trim()) { Alert.alert('Habit name required','Enter a name for this habit.'); return; }
    if (!habitDays.length) { Alert.alert('Choose days','Select at least one day to follow this habit.'); return; }
    const db=await dbPromise;
    await db.runAsync('INSERT INTO habits (id,name,days,created_at,duration_days) VALUES (?,?,?,?,?)',makeId(),habitName.trim(),JSON.stringify(WEEKDAYS.filter(d=>habitDays.includes(d))),new Date().toISOString(),challengeDuration);
    setHabitModal(false); await refreshHabits();
  }
  function openCompletion(h:Habit,date:string) {
    const existing=habitLogs.find(x=>x.habit_id===h.id&&x.completed_date===date);
    setCompletionHabit(h); setCompletionDate(date); setCompletionFeedback(existing?.feedback||''); setCompletionModal(true);
  }
  async function saveCompletion() {
    if (!completionHabit) return;
    const today=dayKey(new Date());
    const startDate=dayKey(new Date(completionHabit.created_at));
    if (completionDate>today) { Alert.alert('Future date','You can only record a challenge after completing it.'); return; }
    if (completionDate<startDate) { Alert.alert('Before challenge start','Choose a date on or after this challenge started.'); return; }
    const scheduledDays=JSON.parse(completionHabit.days) as string[];
    const selectedWeekday=WEEKDAYS[new Date(completionDate+'T12:00:00').getDay()];
    if (!scheduledDays.includes(selectedWeekday)) { Alert.alert('Rest day','This habit is not scheduled for '+selectedWeekday+'.'); return; }
    try {
      const db=await dbPromise;
      await db.runAsync('INSERT OR REPLACE INTO habit_logs (id,habit_id,completed_date,feedback) VALUES (?,?,?,?)',makeId(),completionHabit.id,completionDate,completionFeedback.trim()||null);
      setCompletionModal(false); await refreshHabits();
    } catch { Alert.alert('Could not save','Your progress was not saved. Please try again.'); }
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
    if (reminder.trim() && !validDate(reminder)) { Alert.alert('Check reminder date','Use a future date/time like 2026-12-01T09:30.'); return; }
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
  function addFolder() {
    setFolderName('');
    setFolderModal(true);
  }

  async function saveFolder() {
    const clean=folderName.trim();
    if (!clean) { Alert.alert('Folder name required','Enter a name for your folder.'); return; }
    try {
      const db=await dbPromise;
      await db.runAsync('INSERT INTO folders (id,name,created_at) VALUES (?,?,?)',makeId(),clean,new Date().toISOString());
      setFolderModal(false);
      await refresh();
    } catch {
      Alert.alert('Folder already exists','Choose a different folder name.');
    }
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

  const theme = darkMode ? {bg:'#020202',surface:'#171414',surface2:'#241B1A',text:'#F7F5F5',muted:'#B7AFB0',border:'#3D3030',soft:'#321E1D',field:'#241B1A'} : {bg:BG,surface:'#F7F6F6',surface2:'#EEE9EA',text:INK,muted:MUTED,border:'#C9C2C5',soft:'#F1E7E7',field:'#F1EEEE'};

  return <SafeAreaView style={[s.safe,{backgroundColor:theme.bg}]}>
    <StatusBar style={darkMode?'light':'dark'}/>
    {tab==='Home'&&<>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{paddingBottom:118}}>
        <View style={[s.header,{paddingTop:18}]}>
          <View style={{flex:1}}>
            <Text style={[s.brand,{color:darkMode?'#FF6558':'#A51407'}]}>HABY · YOUR HABIT SPACE</Text>
            <Text style={[s.heading,{fontSize:25,color:theme.text}]}>Today's habits</Text>
            <Text style={[s.sub,{color:theme.muted}]}>{new Date().toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'short'})} · One day at a time</Text>
          </View>
          <Pressable onPress={()=>setTab('Profile')} style={{width:42,height:42,borderRadius:21,backgroundColor:theme.surface,borderWidth:1,borderColor:theme.border,alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:19,color:theme.text}}>☻</Text></Pressable>
        </View>
        <View style={{marginHorizontal:20,marginTop:8,backgroundColor:darkMode?'#321E1D':'#F1E7E7',borderRadius:22,padding:18}}>
          <Text style={{fontSize:10,fontWeight:'900',letterSpacing:1.2,color:darkMode?'#E8B9B5':'#571D19'}}>DAILY PROGRESS</Text>
          <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginTop:8}}>
            <View style={{flex:1}}>
              <Text style={{fontSize:24,fontWeight:'900',color:theme.text}}>{habitLogs.filter(x=>x.completed_date===dayKey(new Date())).length}/{habits.filter(h=>JSON.parse(h.days).includes(WEEKDAYS[new Date().getDay()])).length} completed</Text>
              <Text style={{fontSize:11,color:theme.muted,marginTop:7}}>🔥 Best streak: {Math.max(0,...habits.map(h=>habitLogs.filter(x=>x.habit_id===h.id).length))} days</Text>
            </View>
            <View style={{width:82,height:82,borderRadius:41,borderWidth:7,borderColor:darkMode?'#463234':'#E4DADC',alignItems:'center',justifyContent:'center'}}>
              <View style={{position:'absolute',width:82,height:82,borderRadius:41,borderWidth:7,borderColor:'transparent',borderTopColor:'#EB1B09',borderRightColor:'#EB1B09',transform:[{rotate:'-45deg'}]}}/>
              <Text style={{fontSize:18,fontWeight:'900',color:theme.text}}>{(()=>{const n=habits.filter(h=>JSON.parse(h.days).includes(WEEKDAYS[new Date().getDay()])).length;const d=habitLogs.filter(x=>x.completed_date===dayKey(new Date())).length;return n?Math.min(100,Math.round(d/n*100)):0;})()}%</Text>
            </View>
          </View>
          <View style={{height:8,borderRadius:8,backgroundColor:darkMode?'#463234':'#E4DADC',marginTop:16,overflow:'hidden'}}><View style={{height:8,borderRadius:8,backgroundColor:'#EB1B09',width:percentWidth((()=>{const n=habits.filter(h=>JSON.parse(h.days).includes(WEEKDAYS[new Date().getDay()])).length;const d=habitLogs.filter(x=>x.completed_date===dayKey(new Date())).length;return n?Math.min(100,d/n*100):0;})())}}/></View>
        </View>
        <View style={{marginHorizontal:20,marginTop:16,flexDirection:'row',gap:9}}>
          <View style={{flex:1,backgroundColor:theme.surface,borderRadius:17,padding:14,borderWidth:1,borderColor:theme.border}}><Text style={{fontSize:10,color:theme.muted}}>ACTIVE HABITS</Text><Text style={{fontSize:22,fontWeight:'900',color:theme.text,marginTop:5}}>{habits.length}</Text><Text style={{fontSize:10,color:theme.muted}}>Your routines</Text></View>
          <View style={{flex:1,backgroundColor:theme.surface,borderRadius:17,padding:14,borderWidth:1,borderColor:theme.border}}><Text style={{fontSize:10,color:theme.muted}}>COMPLETED TODAY</Text><Text style={{fontSize:22,fontWeight:'900',color:theme.text,marginTop:5}}>{habitLogs.filter(x=>x.completed_date===dayKey(new Date())).length}</Text><Text style={{fontSize:10,color:theme.muted}}>Small wins count</Text></View>
        </View>
        <View style={{paddingHorizontal:20,marginTop:22}}>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12}}><Text style={{fontSize:19,fontWeight:'900',color:theme.text}}>Today's habits</Text><Pressable onPress={()=>setTab('Challenges')}><Text style={{fontSize:11,fontWeight:'900',color:'#A51407'}}>See all →</Text></Pressable></View>
          {habits.length===0?<View style={{backgroundColor:theme.surface,borderRadius:20,padding:18,borderWidth:1,borderColor:theme.border}}><Text style={{fontSize:16,fontWeight:'900',color:theme.text}}>Start with one small habit</Text><Text style={{fontSize:12,color:theme.muted,marginTop:6}}>Add a routine and choose the days you want to follow it.</Text><Pressable onPress={openNewHabit} style={[s.primaryButton,{backgroundColor:'#EB1B09'}]}><Text style={s.primaryText}>＋ Create first habit</Text></Pressable></View>:habits.filter(h=>JSON.parse(h.days).includes(WEEKDAYS[new Date().getDay()])).map(h=>{const done=habitLogs.some(x=>x.habit_id===h.id&&x.completed_date===dayKey(new Date()));const log=habitLogs.find(x=>x.habit_id===h.id&&x.completed_date===dayKey(new Date()));return <View key={h.id} style={{backgroundColor:theme.surface,borderRadius:16,padding:13,marginBottom:9,borderWidth:1,borderColor:theme.border,flexDirection:'row',alignItems:'center',gap:11}}><View style={{width:38,height:38,borderRadius:13,backgroundColor:darkMode?'#321E1D':'#F1E7E7',alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:19}}>{/read|book/i.test(h.name)?'📚':/run|walk|exercise|workout/i.test(h.name)?'🏃':/meditat|breath|yoga/i.test(h.name)?'🧘':/water/i.test(h.name)?'💧':'✦'}</Text></View><View style={{flex:1}}><Text style={{fontSize:13,fontWeight:'900',color:theme.text}}>{h.name}</Text><Text style={{fontSize:10,color:theme.muted,marginTop:3}}>{done?'Completed today ✓': 'Scheduled for today'}{log?.feedback?' · '+log.feedback:''}</Text></View><Pressable onPress={()=>done?openCompletion(h,dayKey(new Date())):openCompletion(h,dayKey(new Date()))} style={{width:27,height:27,borderRadius:14,borderWidth:1.5,borderColor:done?'#EB1B09':theme.border,backgroundColor:done?'#EB1B09':'transparent',alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:15,color:'#FFFFFF',fontWeight:'900'}}>{done?'✓':''}</Text></Pressable></View>;})}
        </View>
        <View style={{paddingHorizontal:20,marginTop:8,flexDirection:'row',gap:10}}>
          <Pressable onPress={()=>setTab('Calendar')} style={{flex:1,backgroundColor:darkMode?'#321E1D':'#E8D8D6',padding:15,borderRadius:17}}><Text style={{fontSize:20}}>▦</Text><Text style={{fontSize:12,fontWeight:'900',color:theme.text,marginTop:8}}>Habit calendar</Text><Text style={{fontSize:10,color:theme.muted,marginTop:3}}>View your month</Text></Pressable>
          <Pressable onPress={()=>setTab('Notes')} style={{flex:1,backgroundColor:darkMode?'#303F4D':'#EEE9EA',padding:15,borderRadius:17}}><Text style={{fontSize:20}}>▤</Text><Text style={{fontSize:12,fontWeight:'900',color:theme.text,marginTop:8}}>My notes</Text><Text style={{fontSize:10,color:theme.muted,marginTop:3}}>{notes.filter(n=>!n.archived).length} saved sheets</Text></Pressable>
        </View>
      </ScrollView>
    </>}
    {tab==='Notes'&&<>
      <Header title="Your notes" sub="A separate space for your thoughts and ideas"/>
      <View style={[s.search,{backgroundColor:darkMode?'#1B2738':'#FFFFFF',borderColor:theme.border}]}><Text style={{fontSize:18,color:MUTED}}>⌕</Text><TextInput value={search} onChangeText={setSearch} placeholder="Search notes" placeholderTextColor="#9AA6B8" style={[s.searchInput,{color:theme.text}]}/></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filters}>
        {['All',...folders].map(f=><Pressable key={f} onPress={()=>setFolderFilter(f)} style={[s.filter,{backgroundColor:folderFilter===f?BLUE:'#FFFFFF'}]}><Text style={{color:folderFilter===f?'#FFFFFF':MUTED,fontSize:12,fontWeight:'700'}}>{f}</Text></Pressable>)}
      </ScrollView>
      <FlatList data={visibleNotes} keyExtractor={n=>n.id} renderItem={({item})=><NoteCard item={item}/>} contentContainerStyle={{paddingHorizontal:20,paddingBottom:110,gap:12}} ListEmptyComponent={<Text style={s.empty}>No notes yet. Create your first note.</Text>}/>
      <Pressable onPress={newNote} style={s.fab}><Text style={s.fabText}>＋</Text></Pressable>
    </>}
    {tab==='Challenges'&&<>
      <Header title="Your challenges" sub="Build consistency, one completed day at a time"/>
      <ScrollView contentContainerStyle={{padding:20,paddingBottom:120,gap:14}}>
        <View style={{backgroundColor:darkMode?'#321E1D':'#F1E7E7',borderRadius:22,padding:18}}>
          <Text style={{fontSize:10,fontWeight:'900',letterSpacing:1,color:darkMode?'#E8B9B5':'#571D19'}}>YOUR CHALLENGE JOURNEY</Text>
          <Text style={{fontSize:25,fontWeight:'900',color:theme.text,marginTop:7}}>{habits.length} active {habits.length===1?'challenge':'challenges'}</Text>
          <Text style={{fontSize:11,color:theme.muted,marginTop:4}}>Every check-in moves you closer to level 100.</Text>
          <View style={{flexDirection:'row',gap:8,marginTop:16}}>
            <View style={{flex:1,backgroundColor:theme.surface,borderRadius:14,padding:12}}><Text style={{fontSize:21,fontWeight:'900',color:'#EB1B09'}}>{habitLogs.length}</Text><Text style={{fontSize:10,color:theme.muted}}>Total check-ins</Text></View>
            <View style={{flex:1,backgroundColor:theme.surface,borderRadius:14,padding:12}}><Text style={{fontSize:21,fontWeight:'900',color:'#EB1B09'}}>{habits.filter(h=>habitLogs.filter(x=>x.habit_id===h.id).length>=(h.duration_days||100)).length}</Text><Text style={{fontSize:10,color:theme.muted}}>Challenges cleared</Text></View>
          </View>
          <Pressable onPress={()=>setTab('Calendar')} style={{marginTop:13,alignSelf:'flex-start',paddingHorizontal:13,paddingVertical:9,borderRadius:12,backgroundColor:darkMode?'#463234':'#E7D5D5'}}><Text style={{fontSize:11,fontWeight:'900',color:theme.text}}>Open progress calendar →</Text></Pressable>
        </View>
        <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
          <View><Text style={{fontSize:19,fontWeight:'900',color:theme.text}}>My challenges</Text><Text style={{fontSize:10,color:theme.muted,marginTop:3}}>Choose a challenge and level up to 100</Text></View>
          <Pressable onPress={openNewHabit} style={{backgroundColor:'#EB1B09',borderRadius:13,paddingHorizontal:13,paddingVertical:10}}><Text style={{fontSize:11,fontWeight:'900',color:'#FFFFFF'}}>＋ New</Text></Pressable>
        </View>
        {habits.length===0?<View style={{backgroundColor:theme.surface,borderRadius:20,padding:20,borderWidth:1,borderColor:theme.border,gap:9}}><Text style={{fontSize:17,fontWeight:'900',color:theme.text}}>Start your first challenge</Text><Text style={{fontSize:12,color:theme.muted,lineHeight:18}}>Pick a habit, choose 100, 200 or 365 days, then log each completed day to unlock milestones.</Text><Pressable onPress={openNewHabit} style={{backgroundColor:'#EB1B09',padding:14,borderRadius:14,alignItems:'center'}}><Text style={{color:'#FFFFFF',fontWeight:'900'}}>Create a challenge</Text></Pressable></View>:habits.map(h=>{
          const logs=habitLogs.filter(x=>x.habit_id===h.id);
          const total=scheduledTarget(dayKey(new Date(h.created_at)),JSON.parse(h.days) as string[],h.duration_days||100);
          const percent=Math.min(100,Math.round(logs.length/total*100));
          const level=Math.min(100,Math.floor(logs.length/total*100));
          const milestones=[10,25,50,75,100];
          const next=milestones.find(m=>m>percent);
          const start=dayKey(new Date(h.created_at));
          const last=logs.length?logs[0].completed_date:'Not started';
          return <View key={h.id} style={{backgroundColor:theme.surface,borderRadius:21,padding:16,borderWidth:1,borderColor:theme.border,gap:12}}>
            <View style={{flexDirection:'row',alignItems:'center',gap:11}}>
              <View style={{width:46,height:46,borderRadius:15,backgroundColor:darkMode?'#321E1D':'#F1E7E7',alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:22}}>{/read|book/i.test(h.name)?'📚':/run|walk|exercise|workout/i.test(h.name)?'🏃':/meditat|breath|yoga/i.test(h.name)?'🧘':/water/i.test(h.name)?'💧':/write|journal/i.test(h.name)?'✍️':'✦'}</Text></View>
              <View style={{flex:1}}><Text style={{fontSize:15,fontWeight:'900',color:theme.text}}>{h.name}</Text><Text style={{fontSize:10,color:theme.muted,marginTop:3}}>{h.duration_days||100}-day challenge · Started {start}</Text></View>
              <Pressable onPress={()=>deleteHabit(h)} hitSlop={10}><Text style={{fontSize:20,color:theme.muted}}>···</Text></Pressable>
            </View>
            <View style={{flexDirection:'row',alignItems:'flex-end',justifyContent:'space-between'}}>
              <View><Text style={{fontSize:10,fontWeight:'900',letterSpacing:1,color:theme.muted}}>CURRENT LEVEL</Text><Text style={{fontSize:31,fontWeight:'900',color:'#EB1B09',marginTop:2}}>LVL {level}</Text></View>
              <View style={{alignItems:'flex-end'}}><Text style={{fontSize:23,fontWeight:'900',color:theme.text}}>{percent}%</Text><Text style={{fontSize:10,color:theme.muted}}>{logs.length} / {total} scheduled check-ins</Text></View>
            </View>
            <View style={{height:12,borderRadius:8,backgroundColor:darkMode?'#463234':'#E4DADC',overflow:'hidden'}}><View style={{height:12,borderRadius:8,backgroundColor:'#EB1B09',width:percentWidth(percent)}}/></View>
            <View style={{flexDirection:'row',justifyContent:'space-between',marginTop:1}}>
              {milestones.map(m=><View key={m} style={{alignItems:'center',flex:1,gap:4}}><View style={{width:24,height:24,borderRadius:12,backgroundColor:percent>=m?'#EB1B09':theme.surface2,borderWidth:1,borderColor:percent>=m?'#EB1B09':theme.border,alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:9,fontWeight:'900',color:percent>=m?'#FFFFFF':theme.muted}}>{percent>=m?'✓':m}</Text></View><Text style={{fontSize:9,color:percent>=m?'#EB1B09':theme.muted,fontWeight:percent>=m?'900':'500'}}>{m}%</Text></View>)}
            </View>
            <View style={{backgroundColor:darkMode?'#2A2020':'#F7EEEE',borderRadius:13,padding:11}}>
              <Text style={{fontSize:11,fontWeight:'900',color:theme.text}}>{percent>=100?'🏆 Challenge completed!':next?'Next milestone: '+next+'%':'Keep going!'}</Text>
              <Text style={{fontSize:10,color:theme.muted,marginTop:3}}>{percent>=100?'You reached the final level. Excellent consistency.':next?Math.max(0,Math.ceil(total*next/100)-logs.length)+' more completed days to unlock the next milestone.':'Keep your routine going.'}</Text>
            </View>
            <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
              <View><Text style={{fontSize:10,color:theme.muted}}>Last check-in</Text><Text style={{fontSize:11,fontWeight:'800',color:theme.text,marginTop:2}}>{last}</Text></View>
              <Pressable onPress={()=>openCompletion(h,homeSelectedDate)} style={{backgroundColor:'#EB1B09',paddingHorizontal:15,paddingVertical:11,borderRadius:13}}><Text style={{fontSize:11,fontWeight:'900',color:'#FFFFFF'}}>Log selected date</Text></Pressable>
            </View>
          </View>;
        })}
      </ScrollView>
    </>}
    {tab==='Calendar'&&<>
      <Header title="Calendar" sub="Your habit history, one day at a time"/>
      <ScrollView contentContainerStyle={{padding:20,paddingBottom:115,gap:15}}>
        <View style={{backgroundColor:theme.surface,borderRadius:20,padding:17,borderWidth:1,borderColor:theme.border}}>
          <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:18}}>
            <Text style={{fontSize:15,fontWeight:'900',color:theme.text}}>{calendarMonth.toLocaleDateString(undefined,{month:'long',year:'numeric'})}</Text>
            <View style={{flexDirection:'row',gap:18}}><Pressable onPress={()=>setCalendarMonth(new Date(calendarMonth.getFullYear(),calendarMonth.getMonth()-1,1))}><Text style={{fontSize:22,color:theme.text}}>‹</Text></Pressable><Pressable onPress={()=>setCalendarMonth(new Date(calendarMonth.getFullYear(),calendarMonth.getMonth()+1,1))}><Text style={{fontSize:22,color:theme.text}}>›</Text></Pressable></View>
          </View>
          <View style={{flexDirection:'row',justifyContent:'space-around',marginBottom:9}}>{WEEKDAYS.map(d=><Text key={d} style={{width:'13%',textAlign:'center',fontSize:10,color:theme.muted}}>{d}</Text>)}</View>
          <View style={{flexDirection:'row',flexWrap:'wrap'}}>
            {Array.from({length:new Date(calendarMonth.getFullYear(),calendarMonth.getMonth(),1).getDay()},(_,i)=><View key={'blank'+i} style={{width:'14.28%',height:42}}/>)}
            {Array.from({length:new Date(calendarMonth.getFullYear(),calendarMonth.getMonth()+1,0).getDate()},(_,i)=>{const d=new Date(calendarMonth.getFullYear(),calendarMonth.getMonth(),i+1);const key=dayKey(d);const done=habitLogs.filter(x=>x.completed_date===key).length;const selected=homeSelectedDate===key;return <Pressable key={key} onPress={()=>setHomeSelectedDate(key)} style={{width:'14.28%',height:42,alignItems:'center',justifyContent:'center'}}><View style={{width:31,height:31,borderRadius:16,alignItems:'center',justifyContent:'center',backgroundColor:selected?'#EB1B09':done?(darkMode?'#684D43':'#FFE4D8'):theme.surface2}}><Text style={{fontSize:10,fontWeight:selected?'900':'500',color:selected?'#FFFFFF':theme.text}}>{i+1}</Text></View></Pressable>;})}
          </View>
        </View>
        <View style={{backgroundColor:theme.surface,borderRadius:18,padding:17,borderWidth:1,borderColor:theme.border}}>
          <Text style={{fontSize:10,fontWeight:'900',letterSpacing:1,color:theme.muted}}>SELECTED DAY</Text>
          <Text style={{fontSize:23,fontWeight:'900',color:theme.text,marginTop:6}}>{new Date(homeSelectedDate+'T12:00:00').toLocaleDateString(undefined,{day:'numeric',month:'long',year:'numeric'})}</Text>
          <Text style={{fontSize:11,color:theme.muted,marginTop:4}}>{habitLogs.filter(x=>x.completed_date===homeSelectedDate).length} habit completions recorded</Text>
          {habitLogs.filter(x=>x.completed_date===homeSelectedDate).map(log=>{const h=habits.find(x=>x.id===log.habit_id);return <View key={log.id} style={{paddingVertical:10,borderBottomWidth:1,borderBottomColor:theme.border}}><Text style={{fontSize:12,fontWeight:'800',color:theme.text}}>✓  {h?.name||'Habit'}</Text>{log.feedback?<Text style={{fontSize:10,color:theme.muted,marginTop:3}}>{log.feedback}</Text>:null}</View>;})}
        </View>
        <View style={{backgroundColor:darkMode?'#321E1D':'#F1E7E7',borderRadius:18,padding:17}}><Text style={{fontSize:10,fontWeight:'900',color:'#571D19'}}>MONTHLY OVERVIEW</Text><Text style={{fontSize:24,fontWeight:'900',color:theme.text,marginTop:6}}>{habitLogs.filter(x=>{const d=new Date(x.completed_date+'T12:00:00');return d.getMonth()===calendarMonth.getMonth()&&d.getFullYear()===calendarMonth.getFullYear();}).length} completed logs</Text><Text style={{fontSize:11,color:theme.muted,marginTop:4}}>Peach marks show days with at least one completed habit.</Text></View>
      </ScrollView>
    </>}
    {tab==='Profile'&&<>
      <Header title="Your profile" sub="Preferences and personal settings"/>
      <ScrollView contentContainerStyle={{padding:20,paddingBottom:115,gap:14}}>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border,alignItems:'center',padding:24}]}><View style={{width:68,height:68,borderRadius:24,backgroundColor:darkMode?'#321E1D':'#F1E7E7',alignItems:'center',justifyContent:'center'}}><Text style={{fontSize:34,fontWeight:'900',color:'#A51407'}}>H</Text></View><Text style={{fontSize:20,fontWeight:'900',color:theme.text,marginTop:12}}>Haby</Text><Text style={{fontSize:10,color:theme.muted,marginTop:4}}>made with love by VK &amp; His Companion &quot;AI&quot;</Text></View>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={[s.section,{color:theme.muted}]}>APPEARANCE</Text><View style={s.settingRow}><View style={{flex:1}}><Text style={[s.settingLabel,{color:theme.text}]}>Dark mode</Text><Text style={{fontSize:10,color:theme.muted,marginTop:4}}>Choose a comfortable look</Text></View><Pressable onPress={toggleTheme} style={{backgroundColor:darkMode?'#EB1B09':'#E6ECF5',borderRadius:20,paddingHorizontal:14,paddingVertical:8}}><Text style={{fontSize:11,fontWeight:'900',color:darkMode?'#FFFFFF':'#52627A'}}>{darkMode?'ON':'OFF'}</Text></Pressable></View><View style={{flexDirection:'row',gap:8,marginTop:12}}><Pressable onPress={()=>{setDarkMode(false);SecureStore.setItemAsync('trackii.theme','light').catch(()=>{});}} style={{flex:1,padding:12,borderRadius:12,backgroundColor:!darkMode?'#EB1B09':theme.surface2,alignItems:'center'}}><Text style={{color:!darkMode?'#FFFFFF':theme.text,fontWeight:'800'}}>☀ Light</Text></Pressable><Pressable onPress={()=>{setDarkMode(true);SecureStore.setItemAsync('trackii.theme','dark').catch(()=>{});}} style={{flex:1,padding:12,borderRadius:12,backgroundColor:darkMode?'#EB1B09':theme.surface2,alignItems:'center'}}><Text style={{color:darkMode?'#FFFFFF':theme.text,fontWeight:'800'}}>☾ Dark</Text></Pressable></View></View>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={s.section}>YOUR DATA</Text><View style={s.settingRow}><Text style={s.settingLabel}>Habits</Text><Text style={s.settingValue}>{habits.length}</Text></View><View style={s.settingRow}><Text style={s.settingLabel}>Notes & sheets</Text><Text style={s.settingValue}>{notes.length}</Text></View><View style={s.settingRow}><Text style={s.settingLabel}>Storage</Text><Text style={s.settingValue}>Local SQLite</Text></View><View style={s.settingRow}><Text style={s.settingLabel}>App lock</Text><Text style={s.settingValue}>Biometric</Text></View><Pressable style={s.outlineButton} onPress={()=>setTab('Notes')}><Text style={s.outlineText}>Open my notes & sheets</Text></Pressable><Pressable style={s.outlineButton} onPress={exportBackup}><Text style={s.outlineText}>Export notes backup (JSON)</Text></Pressable></View>
        <View style={[s.settingsCard,{backgroundColor:theme.surface,borderColor:theme.border}]}><Text style={s.section}>ABOUT</Text><Text style={s.settingValue}>Haby · Version 1.0.0</Text><Text style={s.smallPrint}>made with love by VK &amp; His Companion &quot;AI&quot;</Text></View>
      </ScrollView>
    </>}
    <View style={[s.tabBar,{backgroundColor:theme.surface,borderColor:theme.border,height:66,paddingTop:5,bottom:12,left:14,right:14,borderRadius:25,borderWidth:1,borderTopWidth:1,elevation:9,shadowColor:'#571D19',shadowOpacity:0.10,shadowRadius:14,shadowOffset:{width:0,height:5}}]}>
      {([{t:'Home',icon:'⌂'},{t:'Notes',icon:'▤'},{t:'ADD',icon:'＋'},{t:'Challenges',icon:'⚑'},{t:'Profile',icon:'♙'}] as const).map((item)=><Pressable key={item.t} onPress={()=>item.t==='ADD'?openNewHabit():setTab(item.t)} style={[s.tab,{justifyContent:'center',gap:3}]}><View style={item.t==='ADD'?{width:42,height:42,borderRadius:21,backgroundColor:'#EB1B09',alignItems:'center',justifyContent:'center',marginTop:-20,elevation:4}:undefined}><Text style={{fontSize:item.t==='ADD'?27:19,color:item.t==='ADD'?'#FFFFFF':tab===item.t?'#EB1B09':theme.muted,fontWeight:'700'}}>{item.icon}</Text></View>{item.t!=='ADD'&&<Text style={[s.tabText,{color:tab===item.t?'#EB1B09':theme.muted,fontWeight:tab===item.t?'900':'500'}]}>{item.t}</Text>}</Pressable>)}
    </View>


    <Modal visible={folderModal} animationType="fade" transparent onRequestClose={()=>setFolderModal(false)}>
      <View style={{flex:1,backgroundColor:'rgba(0,0,0,0.38)',justifyContent:'center',padding:24}}>
        <View style={{backgroundColor:darkMode?'#201B1B':'#FFFFFF',borderRadius:22,padding:20}}>
          <Text style={{fontSize:18,fontWeight:'900',color:darkMode?'#F7F5F5':'#020202'}}>New folder</Text>
          <Text style={{fontSize:12,color:darkMode?'#B7AFB0':'#777174',marginTop:6,marginBottom:14}}>Organise your sheets into a separate folder.</Text>
          <TextInput value={folderName} onChangeText={setFolderName} placeholder="e.g. Personal projects" placeholderTextColor="#999" autoFocus returnKeyType="done" onSubmitEditing={saveFolder} style={[s.field,{color:darkMode?'#FFFFFF':'#020202'}]}/>
          <View style={{flexDirection:'row',justifyContent:'flex-end',gap:10,marginTop:18}}>
            <Pressable onPress={()=>setFolderModal(false)} style={{paddingVertical:11,paddingHorizontal:16}}><Text style={{fontWeight:'800',color:darkMode?'#DDD':'#666'}}>Cancel</Text></Pressable>
            <Pressable onPress={saveFolder} style={{backgroundColor:'#EB1B09',borderRadius:12,paddingVertical:11,paddingHorizontal:18}}><Text style={{fontWeight:'900',color:'#FFFFFF'}}>Create</Text></Pressable>
          </View>
        </View>
      </View>
    </Modal>
    <Modal visible={habitModal} animationType="slide" onRequestClose={()=>setHabitModal(false)}>
      <SafeAreaView style={s.modalSafe}><View style={s.editorHeader}><Pressable onPress={()=>setHabitModal(false)}><Text style={s.cancel}>Cancel</Text></Pressable><Text style={s.editorTitle}>New habit</Text><Pressable onPress={saveHabit}><Text style={s.save}>Save</Text></Pressable></View><ScrollView contentContainerStyle={{padding:22}}><Text style={s.section}>HABIT NAME</Text><TextInput value={habitName} onChangeText={setHabitName} placeholder="e.g. Read for 20 minutes" style={s.field}/><Text style={[s.section,{marginTop:24}]}>CHALLENGE DURATION</Text><Text style={s.smallPrint}>Your level is based on completed days within this challenge.</Text><View style={{flexDirection:'row',gap:8,marginTop:12}}>{([100,200,365] as const).map(n=><Pressable key={n} onPress={()=>setChallengeDuration(n)} style={{flex:1,paddingVertical:14,borderRadius:14,alignItems:'center',backgroundColor:challengeDuration===n?'#EB1B09':(darkMode?'#2A2020':'#F1E7E7')}}><Text style={{fontSize:17,fontWeight:'900',color:challengeDuration===n?'#FFFFFF':theme.text}}>{n}</Text><Text style={{fontSize:9,color:challengeDuration===n?'#FFFFFF':theme.muted}}>days</Text></Pressable>)}</View><Text style={[s.section,{marginTop:24}]}>FOLLOW THESE DAYS</Text><Text style={s.smallPrint}>Select every day you want this habit to appear in your routine.</Text><View style={{flexDirection:'row',flexWrap:'wrap',gap:8,marginTop:14}}>{WEEKDAYS.map(d=>{const selected=habitDays.includes(d);return <Pressable key={d} onPress={()=>setHabitDays(old=>selected?old.filter(x=>x!==d):WEEKDAYS.filter(x=>x===d||old.includes(x)))} style={[s.filter,{backgroundColor:selected?BLUE:'#F2F5FA',paddingHorizontal:16,paddingVertical:13}]}><Text style={{color:selected?'#FFFFFF':MUTED,fontWeight:'800'}}>{d}</Text></Pressable>;})}</View></ScrollView></SafeAreaView>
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
