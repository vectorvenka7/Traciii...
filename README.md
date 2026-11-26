# Haby — full project source

A local-first personal notes app for Android and iOS, built with Expo React Native and TypeScript.

## Confirmed product choices
- Storage: local SQLite database
- AI: online, configurable OpenAI-compatible chat-completions endpoint
- Security: biometric unlock with device passcode fallback
- Design: elegant, minimal blue interface
- App ID: `com.haby.notes`

## Build-size optimisations\n- Android release builds enable R8 minification, ProGuard optimisation and resource shrinking.\n- SQLite FTS extension is disabled because the app does not currently use full-text search.\n- Camera permission is not requested; attachments use the photo/video library picker.\n\n## Included
- Home, Sheets, Schedule, AI and Settings screens
- SQLite notes and folder tables
- Create, edit, search, pin and delete notes
- Per-sheet background colors
- Image and video attachment with app-private media copy where supported
- Local reminders and notifications
- Online AI chat-completions integration
- API key stored with Expo SecureStore
- Biometric gate using Expo Local Authentication
- JSON note backup export
- EAS Android APK build profile

## Important implementation notes
1. The AI screen uses a configurable OpenAI-compatible endpoint. Set the endpoint, model and API key in Settings. The default endpoint is OpenAI's chat-completions endpoint and the default model is `gpt-4o-mini`.
2. A mobile app cannot keep a provider API key as safe as a private server proxy. SecureStore protects local-at-rest storage, but a determined attacker may still extract a key from a personal app/device. Use a restricted key and provider spending limits. For a public release, move AI requests behind your own backend.
3. Biometric authentication requires a device with enrolled fingerprint/face authentication. If biometrics are not enrolled, the app warns and allows the current session to continue rather than permanently locking you out.
4. This source is a development project, not a tested/signed APK. The build and signing steps below still need to be run.

## Run locally
1. Install Node.js 20 LTS or newer and Git.
2. Extract this ZIP.
3. Run `npm install`.
4. Run `npx expo start`.
5. Install Expo Go on a test phone and scan the QR code. Native biometric and notification behavior should be tested in a development/release build, not only Expo Go.

## Build a signed Android APK
EAS Build can create and sign the APK in the cloud:
1. `npm install -g eas-cli`
2. `eas login`
3. `eas build:configure`
4. Run `eas build -p android --profile preview`
5. On first build, EAS can generate and manage an Android signing keystore. Keep a secure backup of the keystore and credentials.
6. Download the APK from the completed EAS build page and install it on your Android phone.

For a local Gradle build, Android Studio, a compatible JDK/Android SDK and a configured signing key are required. The included EAS preview profile is the simpler route for a phone-only workflow, but it still requires an EAS account and build quota.

## Project files
- `App.tsx` — application UI, navigation, SQLite operations, biometrics and AI request
- `app.json` — Expo app identity, permissions and native plugins
- `eas.json` — internal APK build profile and production AAB profile
- `package.json` — dependency versions and scripts
