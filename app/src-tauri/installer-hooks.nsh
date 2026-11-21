; A real uninstall removes what the app registered for this Windows user.
; An update keeps it: the app registers itself again at every start.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\app.dm.desktop"
    DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\app.dm.desktop"
    DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\app.dm.desktop"
    DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\app.dm.desktop"
    DeleteRegKey HKCU "Software\Mozilla\NativeMessagingHosts\app.dm.desktop"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Annexb Downloader"
  ${EndIf}
!macroend
