# AH.PROFIT — Android APK Project (`com.ahtraders.ahtrading`)

Complete Android Gradle WebView + WebRTC + Runtime Permissions project for **AH.PROFIT**.

- **App Name (Launcher Label)**: `AH.PROFIT`
- **APK Output Filename**: `AH.PROFIT.apk` (`AH.PROFIT-debug.apk` for debug)
- **Package ID (`applicationId`)**: `com.ahtraders.ahtrading`
- **Live Terminal URL**: `https://ais-pre-cgmdd6nalao43kxzpq2axq-563745948507.asia-east1.run.app`

## Included Native Capabilities & Permissions
- **Runtime Permissions Prompted Automatically**: Microphone (`RECORD_AUDIO`), Camera (`CAMERA`), Notifications (`POST_NOTIFICATIONS`), Photos/Media/Storage (`READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`, `READ_EXTERNAL_STORAGE`), and Bluetooth Audio (`BLUETOOTH_CONNECT`).
- **Two-Way WebRTC Voice & Video Calls**: `WebChromeClient.onPermissionRequest` bridges Android permissions directly to `getUserMedia()` and switches audio routing cleanly to communication mode.
- **File Uploads & Downloads**: Full `<input type="file">` support (gallery picker + in-app camera capture via `FileProvider`) plus `DownloadManager` and Base64/Blob downloads (Profile Card PNG, exports) saved to `Downloads`.
- **Persistent Login & Auth Popups**: `CookieManager` flushed on pause/stop and Chrome-compatible User-Agent + popup window dialog support for Google Sign-In & OAuth flows.

## How to Generate `AH.PROFIT.apk`
1. **Automatic GitHub Actions Build**:
   - Trigger `.github/workflows/build-android-apk.yml` in GitHub Actions and download the **`AH.PROFIT-APK`** artifact (`AH.PROFIT.apk`).
2. **Android Studio**:
   - Open the `/android-apk` folder in Android Studio.
   - Click **Build -> Build Bundle(s) / APK(s) -> Build APK(s)**.
3. **Command Line (JDK 17 + Android SDK + Gradle 8.9+)**:
   - Run `bash android-apk/build-apk.sh` (outputs `android-apk/AH.PROFIT.apk`).
