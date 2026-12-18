; FaceCast Recorder Setup launcher.
; A small, visible splash window (the standard NSIS window, restyled) with a real progress bar while
; FaceCast unpacks to %TEMP%, then FaceCast's own branded installer opens ("FaceCast Recorder.exe --setup").
; No hidden or off-screen windows. The setup file's real size is passed on so the installer can show it.
; Build: makensis -DSRC=<win-unpacked> -DVERSION=1.0.0 -DOUT=<setup.exe> -DICON=<icon.ico> -DSPLASH=<splash.bmp> bootstrap.nsi
Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
RequestExecutionLevel user
XPStyle on

!define APPNAME "FaceCast Recorder"
!define SW 560
!define SH 340

Name "${APPNAME}"
Caption "${APPNAME} Setup"
OutFile "${OUT}"
Icon "${ICON}"
BrandingText " "
AutoCloseWindow true
ShowInstDetails nevershow
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Cogntix"
VIAddVersionKey "LegalCopyright" "Cogntix - cogntix.com"

Var DownloadSize

!macro HideItem ID
  GetDlgItem $3 $HWNDPARENT ${ID}
  ShowWindow $3 0
!macroend

Page instfiles "" SplashShow

Function .onInit
  ; real size of this setup file, shown by the installer as the download size
  FileOpen $0 "$EXEPATH" r
  FileSeek $0 0 END $DownloadSize
  FileClose $0
FunctionEnd

Function SplashShow
  InitPluginsDir
  File "/oname=$PLUGINSDIR\splash.bmp" "${SPLASH}"
  ; borderless window, centred, splash-sized (WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN)
  System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -16, i 0x92000000)'
  System::Call 'user32::GetSystemMetrics(i 0) i .r1'
  System::Call 'user32::GetSystemMetrics(i 1) i .r2'
  IntOp $1 $1 - ${SW}
  IntOp $1 $1 / 2
  IntOp $2 $2 - ${SH}
  IntOp $2 $2 / 2
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r1, i r2, i ${SW}, i ${SH}, i 0x24)'
  ; Windows 11: smooth system-drawn rounded corners (Windows 10 keeps clean square corners)
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 33, *i 2, i 4)'
  ; hide the standard buttons, branding text and lines
  !insertmacro HideItem 1
  !insertmacro HideItem 2
  !insertmacro HideItem 3
  !insertmacro HideItem 1028
  !insertmacro HideItem 1256
  !insertmacro HideItem 1035
  !insertmacro HideItem 1036
  !insertmacro HideItem 1034
  !insertmacro HideItem 1037
  !insertmacro HideItem 1038
  !insertmacro HideItem 1039
  ; splash picture across the whole window, behind the progress bar
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x5400000E, i 0, i 0, i ${SW}, i ${SH}, p $HWNDPARENT, p 0, p 0, p 0) p .r0'
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\splash.bmp", i 0, i 0, i 0, i 0x10) p .r4'
  SendMessage $0 0x172 0 $4
  System::Call 'user32::SetWindowPos(p r0, p 1, i 0, i 0, i 0, i 0, i 0x13)'
  ; keep only the real progress bar of the install page, as a thin red line under "Preparing setup…"
  FindWindow $5 "#32770" "" $HWNDPARENT
  System::Call 'user32::SetWindowPos(p r5, p 0, i 238, i 230, i 282, i 6, i 0x4)'
  GetDlgItem $6 $5 1006
  ShowWindow $6 0
  GetDlgItem $6 $5 1016
  ShowWindow $6 0
  GetDlgItem $6 $5 1027
  ShowWindow $6 0
  GetDlgItem $6 $5 1004
  System::Call 'user32::SetWindowPos(p r6, p 0, i 0, i 0, i 282, i 6, i 0x4)'
  System::Call 'uxtheme::SetWindowTheme(p r6, w "", w "")'
  SendMessage $6 0x2001 0 0x00EFEFEF
  SendMessage $6 0x409 0 0x003C32E8
FunctionEnd

Section
  SetDetailsPrint none
  StrCpy $INSTDIR "$TEMP\${APPNAME} Setup ${VERSION}"
  RMDir /r "$INSTDIR"
  SetOverwrite on
  SetOutPath "$INSTDIR"
  File /r "${SRC}/*"
  Exec '"$INSTDIR\FaceCast Recorder.exe" --setup --download-size=$DownloadSize'
  ; keep the splash up until FaceCast's installer window appears
  Sleep 4000
SectionEnd
