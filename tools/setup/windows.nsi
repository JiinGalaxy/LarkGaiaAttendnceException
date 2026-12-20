Unicode true
RequestExecutionLevel user
Name "AEOMS 考勤助手 ${VERSION}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\AEOMS"
InstallDirRegKey HKCU "Software\AEOMS" "InstallDir"
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "nsDialogs.nsh"
Var Target
Var PathField

!define MUI_WELCOMEPAGE_TITLE "安装 AEOMS ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "先选择安装位置，再到 Edge 或 Chrome 加载扩展。两个浏览器可以共用同一个扩展目录。$\r$\n$\r$\n更新助手和运行环境已包含在安装包内。仅为当前用户安装。"
!insertmacro MUI_PAGE_WELCOME
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择本机可写的安装目录。扩展保存在该目录的 Extension 子文件夹。重装请保留原位置，改用新目录需要重新加载扩展并授权。"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
Page custom LoadExtension
!insertmacro MUI_LANGUAGE "SimpChinese"

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR\Setup\${VERSION}"
  File /r "${PAYLOAD}\*"
  ClearErrors
  ExecWait '"$OUTDIR\runtime\pythonw.exe" -B -E -s "$OUTDIR\tools\aeoms_setup.py"' $0
  IfErrors failed
  StrCmp $0 0 +2
  Goto failed
  ReadINIStr $Target "$OUTDIR\binding.ini" "AEOMS" "Path"
  StrCmp $Target "" failed
  IfFileExists "$Target\manifest.json" 0 failed
  WriteRegStr HKCU "Software\AEOMS" "InstallDir" "$INSTDIR"
  Goto done
  failed:
    SetErrorLevel 1
    Abort "安装未完成，请检查目录权限及安装包。"
  done:
SectionEnd

Function CopyPath
  SendMessage $PathField ${EM_SETSEL} 0 -1
  SendMessage $PathField ${WM_COPY} 0 0
FunctionEnd

Function ShowFolder
  Exec '"$WINDIR\explorer.exe" /select,"$Target"'
FunctionEnd

!macro Browser name exe subdir scheme
Function Open${name}
  ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${exe}" ""
  IfFileExists "$3" found
  ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\App Paths\${exe}" ""
  IfFileExists "$3" found
  StrCpy $3 "$PROGRAMFILES64\${subdir}\${exe}"
  IfFileExists "$3" found
  StrCpy $3 "$PROGRAMFILES32\${subdir}\${exe}"
  IfFileExists "$3" found
  StrCpy $3 "$LOCALAPPDATA\${subdir}\${exe}"
  IfFileExists "$3" found missing
  found:
    ClearErrors
    Exec '"$3" ${scheme}://extensions/'
    IfErrors missing
    ReadINIStr $1 "$OUTDIR\binding.ini" "AEOMS" "ID"
    CreateShortcut "$DESKTOP\AEOMS (${name}).lnk" "$3" "chrome-extension://$1/dashboard.html"
    Return
  missing:
    MessageBox MB_OK "未能打开 ${name}。请在该浏览器的地址栏输入 ${scheme}://extensions/，按向导加载扩展。"
FunctionEnd
!macroend
!insertmacro Browser Edge msedge.exe "Microsoft\Edge\Application" edge
!insertmacro Browser Chrome chrome.exe "Google\Chrome\Application" chrome

Function LoadExtension
  !insertmacro MUI_HEADER_TEXT "最后一步 · 在浏览器中加载 AEOMS" "文件已安装。首次使用时，请在每个需要的浏览器中分别加载一次。"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 12u "1. 复制扩展路径，稍后在浏览器的文件夹选择窗口中粘贴。"
  Pop $0
  ${NSD_CreateText} 0 15u 56% 15u "$Target"
  Pop $PathField
  SendMessage $PathField ${EM_SETREADONLY} 1 0
  ${NSD_CreateButton} 57% 14u 18% 17u "复制路径"
  Pop $0
  ${NSD_OnClick} $0 CopyPath
  ${NSD_CreateButton} 76% 14u 24% 17u "打开文件夹"
  Pop $0
  ${NSD_OnClick} $0 ShowFolder
  ${NSD_CreateLabel} 0 39u 100% 12u "2. 选择浏览器，打开扩展管理页。"
  Pop $0
  ${NSD_CreateButton} 0 54u 47% 20u "打开 Microsoft Edge"
  Pop $0
  ${NSD_OnClick} $0 OpenEdge
  ${NSD_CreateButton} 50% 54u 47% 20u "打开 Google Chrome"
  Pop $0
  ${NSD_OnClick} $0 OpenChrome
  ${NSD_CreateLabel} 0 82u 100% 55u "3. 开启「开发人员模式」或「开发者模式」，点击「加载解压缩的扩展」或「加载已解压的扩展程序」，粘贴路径并选择文件夹。已加载此目录时点「重新加载」。$\r$\n$\r$\n4. 看到 AEOMS 后，打开「连接设置」并启用一键更新。"
  Pop $0
  ${NSD_SetFocus} $PathField
  SendMessage $PathField ${EM_SETSEL} 0 -1
  nsDialogs::Show
FunctionEnd
