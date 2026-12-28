Unicode true
RequestExecutionLevel user
Name "AEOMS 考勤助手 ${VERSION}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\AEOMS"
InstallDirRegKey HKCU "Software\AEOMS" "InstallDir"
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

Var Target
Var PathField
Var EdgeExe
Var ChromeExe
Var EdgeBox
Var ChromeBox
Var UseEdge
Var UseChrome
Var Browsers
Var StatusText
Var CopyBox
Var CopySelected

!define MUI_WELCOMEPAGE_TITLE "安装 AEOMS ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "选择安装位置和浏览器，安装完成后会自动打开所选浏览器。$\r$\n$\r$\n公司已配置 AEOMS 自动安装策略时，由浏览器安装扩展。其他电脑首次使用时，请按提示加载一次本地扩展。"
!insertmacro MUI_PAGE_WELCOME
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择本机可写的安装目录。本地扩展保存在 Extension 文件夹，更新助手保存在同级 Updater 文件夹。重装请保留原位置，改用新目录需要重新加载扩展并授权。"
!insertmacro MUI_PAGE_DIRECTORY
Page custom ChooseBrowsers SaveBrowsers
!insertmacro MUI_PAGE_INSTFILES
Page custom LoadExtension
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro Browser name exe subdir scheme
Function Find${name}
  ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${exe}" ""
  IfFileExists "$3" found
  ${If} ${RunningX64}
    SetRegView 64
    ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\App Paths\${exe}" ""
    SetRegView 32
    IfFileExists "$3" found
  ${EndIf}
  ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\App Paths\${exe}" ""
  IfFileExists "$3" found
  StrCpy $3 "$PROGRAMFILES64\${subdir}\${exe}"
  IfFileExists "$3" found
  StrCpy $3 "$PROGRAMFILES32\${subdir}\${exe}"
  IfFileExists "$3" found
  StrCpy $3 "$LOCALAPPDATA\${subdir}\${exe}"
  IfFileExists "$3" found
  StrCpy $3 ""
  found:
  StrCpy $${name}Exe "$3"
FunctionEnd

Function Open${name}
  ReadINIStr $1 "$OUTDIR\binding.ini" "AEOMS" "${name}ID"
  ReadINIStr $2 "$OUTDIR\binding.ini" "AEOMS" "${name}Mode"
  StrCmp $1 "" missing
  IfFileExists "$${name}Exe" 0 missing
  CreateShortcut "$DESKTOP\AEOMS (${name}).lnk" "$${name}Exe" "chrome-extension://$1/dashboard.html"
  ClearErrors
  ${If} $2 == "managed"
    Exec '"$${name}Exe" ${scheme}://extensions/?id=$1'
    IfErrors missing
    StrCpy $StatusText "$StatusText ${name} · 已检测到公司策略，等待浏览器安装，无需加载文件夹。$\r$\n"
  ${Else}
    Exec '"$${name}Exe" ${scheme}://extensions/'
    IfErrors missing
    StrCpy $StatusText "$StatusText ${name} · 已打开扩展管理页，请加载下方文件夹。$\r$\n"
  ${EndIf}
  Return
  missing:
    StrCpy $StatusText "$StatusText ${name} · 未能启动，请在浏览器中打开 ${scheme}://extensions/。$\r$\n"
FunctionEnd
!macroend
!insertmacro Browser Edge msedge.exe "Microsoft\Edge\Application" edge
!insertmacro Browser Chrome chrome.exe "Google\Chrome\Application" chrome

Function .onInit
  Call FindEdge
  Call FindChrome
  StrCpy $UseEdge 0
  StrCpy $UseChrome 0
  StrCpy $CopySelected 0
  ${If} $EdgeExe != ""
    StrCpy $UseEdge 1
  ${ElseIf} $ChromeExe != ""
    StrCpy $UseChrome 1
  ${EndIf}
FunctionEnd

Function ChooseBrowsers
  !insertmacro MUI_HEADER_TEXT "选择浏览器" "可以同时选择 Microsoft Edge 和 Google Chrome。"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateCheckbox} 0 4u 100% 15u "Microsoft Edge"
  Pop $EdgeBox
  ${NSD_CreateCheckbox} 0 25u 100% 15u "Google Chrome"
  Pop $ChromeBox
  ${If} $EdgeExe == ""
    ${NSD_SetText} $EdgeBox "Microsoft Edge（未检测到，可稍后手动打开）"
  ${EndIf}
  ${If} $ChromeExe == ""
    ${NSD_SetText} $ChromeBox "Google Chrome（未检测到，可稍后手动打开）"
  ${EndIf}
  ${NSD_SetState} $EdgeBox $UseEdge
  ${NSD_SetState} $ChromeBox $UseChrome
  ${NSD_CreateLabel} 0 49u 100% 37u "安装后自动打开所选浏览器，并创建对应的桌面快捷方式。公司已配置自动安装时，无需手动加载。其他电脑可共用同一个 Extension 文件夹。"
  Pop $0
  ${NSD_CreateCheckbox} 0 94u 100% 20u "需要手动加载时，将扩展目录复制到剪贴板"
  Pop $CopyBox
  ${NSD_SetState} $CopyBox $CopySelected
  nsDialogs::Show
FunctionEnd

Function SaveBrowsers
  ${NSD_GetState} $EdgeBox $UseEdge
  ${NSD_GetState} $ChromeBox $UseChrome
  ${NSD_GetState} $CopyBox $CopySelected
  ${If} $UseEdge == 0
  ${AndIf} $UseChrome == 0
    MessageBox MB_ICONEXCLAMATION|MB_OK "请至少勾选一个浏览器。"
    Abort
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  StrCpy $Browsers ""
  ${If} $UseEdge == 1
    StrCpy $Browsers "Edge"
  ${EndIf}
  ${If} $UseChrome == 1
    StrCpy $Browsers "$Browsers Chrome"
  ${EndIf}
  SetOutPath "$INSTDIR\Updater\${VERSION}"
  File /r "${PAYLOAD}\*"
  ClearErrors
  ExecWait '"$OUTDIR\runtime\pythonw.exe" -B -E -s "$OUTDIR\tools\aeoms_setup.py" $Browsers' $0
  IfErrors failed
  StrCmp $0 0 +2
  Goto failed
  ReadINIStr $Target "$OUTDIR\binding.ini" "AEOMS" "Path"
  StrCmp $Target "" done
  IfFileExists "$Target\manifest.json" 0 failed
  Goto done
  failed:
    SetErrorLevel 1
    Abort "安装未完成，请检查浏览器选择、目录权限和安装包。"
  done:
  WriteRegStr HKCU "Software\AEOMS" "InstallDir" "$INSTDIR"
SectionEnd

Function CopyPath
  SendMessage $PathField ${EM_SETSEL} 0 -1
  SendMessage $PathField ${WM_COPY} 0 0
FunctionEnd

Function ShowFolder
  Exec '"$WINDIR\explorer.exe" /select,"$Target"'
FunctionEnd

Function LoadExtension
  !insertmacro MUI_HEADER_TEXT "检查浏览器中的 AEOMS" "在浏览器中看到已启用的 AEOMS 后，即可打开工作台。"
  nsDialogs::Create 1018
  Pop $0
  StrCpy $StatusText ""
  ${If} $Target != ""
    ${NSD_CreateText} 0 42u 56% 15u "$Target"
    Pop $PathField
    SendMessage $PathField ${EM_SETREADONLY} 1 0
    ${NSD_CreateButton} 57% 41u 18% 17u "复制路径"
    Pop $0
    ${NSD_OnClick} $0 CopyPath
    ${NSD_CreateButton} 76% 41u 24% 17u "打开文件夹"
    Pop $0
    ${NSD_OnClick} $0 ShowFolder
    ${If} $CopySelected == 1
      Call CopyPath
    ${EndIf}
    ${NSD_CreateLabel} 0 67u 100% 64u "本地扩展请开启开发人员模式或开发者模式，点「加载解压缩的扩展」或「加载已解压的扩展程序」，粘贴路径并选择文件夹。如果已加载，点「重新加载」。$\r$\n$\r$\n点击工作台版本号，首次使用时允许连接更新助手。"
    Pop $0
  ${Else}
    ${NSD_CreateLabel} 0 47u 100% 50u "浏览器会按公司策略安装和更新 AEOMS。如果没有看到扩展，请重启浏览器后检查，或联系 IT 确认策略和下载地址。"
    Pop $0
  ${EndIf}
  ${If} $UseEdge == 1
    Call OpenEdge
  ${EndIf}
  ${If} $UseChrome == 1
    Call OpenChrome
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 39u "$StatusText"
  Pop $0
  nsDialogs::Show
FunctionEnd
