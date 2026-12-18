Unicode true
RequestExecutionLevel user
Name "AEOMS 考勤助手 ${VERSION}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\AEOMS\Setup\${VERSION}"
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!define MUI_WELCOMEPAGE_TITLE "安装 AEOMS ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "一次安装考勤扩展和更新助手，已包含运行环境及固德威连接配置。$\r$\n$\r$\n仅安装到当前账户。安装后请在 Edge 加载扩展，并在连接设置中允许一键更新。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "首次使用时，在 Edge 扩展管理页开启开发人员模式，点击「加载解压缩的扩展」，选择资源管理器中选中的文件夹。已加载同一目录时点「重新加载」。$\r$\n$\r$\n打开 AEOMS → 连接设置 → 启用一键更新，按提示允许。"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"
Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*"
  ClearErrors
  ExecWait '"$INSTDIR\runtime\pythonw.exe" -B -E -s "$INSTDIR\tools\aeoms_setup.py"' $0
  IfErrors failed
  StrCmp $0 0 +2
  Goto failed
  ReadINIStr $1 "$INSTDIR\binding.ini" "AEOMS" "ID"
  ReadINIStr $2 "$INSTDIR\binding.ini" "AEOMS" "Path"
  StrCmp $1 "" failed
  StrCmp $2 "" failed
  ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" ""
  StrCmp $3 "" 0 found
  ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" ""
  StrCmp $3 "" 0 found
  StrCpy $3 "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
  IfFileExists "$3" found missing
  found:
    IfFileExists "$DESKTOP\AEOMS.lnk" +2
    CreateShortcut "$DESKTOP\AEOMS.lnk" "$3" "chrome-extension://$1/dashboard.html"
    Exec '"$3" edge://extensions/'
    Goto reveal
  missing:
    MessageBox MB_OK "未找到 Microsoft Edge。安装后请在地址栏输入 edge://extensions/ 并加载扩展。"
  reveal:
    Exec '"$WINDIR\explorer.exe" /select,"$2"'
    Goto done
  failed:
    SetErrorLevel 1
    Abort "安装未完成，请检查目录和安装包。"
  done:
SectionEnd
