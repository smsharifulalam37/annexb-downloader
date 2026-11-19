# Count processes left from a previous e2e run: dm-app.exe and the app's WebView2 helpers.
@(Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'dm-app.exe' -or ($_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -like '*app.dm.desktop*')
}).Count
