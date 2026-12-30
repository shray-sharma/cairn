; Cairn's installer: the server as a Windows service, and the desktop app.
;
; A template for Tauri's bundler, which fills in the {{placeholders}} and writes its own .nsh files
; next to the result. Based on Tauri's installer.nsi (2.13); what a friend shouldn't have to answer
; is left out. build.ts sets the CAIRN_ environment variables. README.md has the whole picture.
Target {{installer_target}}
Unicode {{unicode}}
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  SetCompressor /SOLID "{{compression}}"
  SetCompressorDictSize 32
!endif

{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{else}}
{{#each additional_plugins_paths}}
!addplugindir "{{this}}"
{{/each}}
{{/if}}

!include nsDialogs.nsh
!include FileFunc.nsh
!include x64.nsh
!include WinVer.nsh
!include WordFunc.nsh
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"

; Tauri's include files use these names
!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define INSTALLMODE "{{install_mode}}"
!define INSTALLERICON "{{installer_icon}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"

; From build.ts: the unpacked server, the picture and colours, the script for the folder, and the
; service's name
!define STAGE "$%CAIRN_STAGE%"
!define LOOK "$%CAIRN_LOOK%"
!define FOLDERSCRIPT "$%CAIRN_FOLDER_SCRIPT%"
!define SERVICE "$%CAIRN_SERVICE%"

!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
  !define SERVICEROOT HKLM
  !define SERVICEKEY "SYSTEM\CurrentControlSet\Services\${SERVICE}"
  !define USUALFOLDER "$PROGRAMFILES64\${PRODUCTNAME}"
  !define FOLDEROWNER ""
!else
  ; Only for "Cairn Try" (try.ts), which runs without admin rights and has no real service
  RequestExecutionLevel user
  !define SERVICEROOT HKCU
  !define SERVICEKEY "Software\${SERVICE}"
  !define USUALFOLDER "$LOCALAPPDATA\${PRODUCTNAME}"
  !define FOLDEROWNER " -Mine"
!endif

Var PassiveMode      ; for Tauri's files: 1 closes the running app without asking
Var UpdateMode       ; for Tauri's files: never set, so a missing WebView2 is always installed
Var ExistingVersion  ; the installed version, empty without one
Var Installed        ; 1 if there's a Cairn, which stays in its folder; else empty
Var HasServer        ; 1 if that has a server; else empty
Var AppOnly          ; 1 if there's to be no server on this PC, only the app; else empty
Var VersionCompareResult
Var UsedSlot         ; a or b: the server folder the service runs from, or empty
Var NewSlot          ; the other one
Var Message          ; what to tell the person when it fails
Var Doing            ; "Installing" or "Updating to"
Var Done             ; "is installed" or "is up to date"
Var FolderText       ; the folder on the first page
Var Updating         ; 1 if Cairn itself started this, with /UPDATE: only the progress shows

!include "console.nsh"
!include "context.nsh"
!include "process.nsh"
!include "shell.nsh"
!include "${LOOK}\colours.nsh"

Name "${PRODUCTNAME}"
Caption "${PRODUCTNAME}"
UninstallCaption "${PRODUCTNAME}"
; Nothing after it, such as ": Installing"
SubCaption 3 " "
SubCaption 4 " "
UninstallSubCaption 1 " "
UninstallSubCaption 2 " "
Icon "${INSTALLERICON}"
UninstallIcon "${INSTALLERICON}"
XPStyle on
ShowInstDetails nevershow
ShowUninstDetails nevershow
OutFile "${OUTFILE}"
; No "Ignore" when a file can't be written: half a server is worse than none
AllowSkipFiles off
!include "$%CAIRN_WINDOW%"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

; Its own pages (window.nsh) in place of NSIS's
Page custom ShowWelcome
Page instfiles "" ShowProgress LeaveProgress
Page custom ShowFinish LeaveFinish

UninstPage custom un.ShowConfirm
UninstPage instfiles "" un.ShowProgress un.LeaveProgress
UninstPage custom un.ShowFinish

{{#each languages}}
; Not in the path itself: a backslash before it would leave it as it is
!define LANGUAGE "{{this}}"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\${LANGUAGE}.nlf"
{{/each}}
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onGUIInit
  Call Window
FunctionEnd

Function un.onGUIInit
  Call un.Window
FunctionEnd

; The first page also has the folder, unless there's a Cairn already: it stays where it is.
Function ShowWelcome
  ${If} $Updating == 1
    Abort
  ${EndIf}
  Call SayWhat
  !insertmacro Buttons "Install" "Cancel"
  !insertmacro Page
  ${If} $Installed != 1
    !insertmacro FolderRow "Installs in $INSTDIR" ChangeFolder
    StrCpy $0 38
  ${Else}
    StrCpy $0 2
  ${EndIf}
  ; A server that's here stays
  ${If} $HasServer != 1
    StrCpy $BoxTicked $AppOnly
    !insertmacro CheckRow "My server is on another machine" $0 ChangeWhat
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function SayWhat
  ${If} $AppOnly == 1
    !insertmacro Say "${PRODUCTNAME} ${VERSION}" "This puts only Cairn's app on this PC.$\r$\nYou connect it to your server when it opens."
  ${Else}
    !insertmacro Say "${PRODUCTNAME} ${VERSION}" "This puts Cairn's server and app on this PC.$\r$\nYour entries stay here."
  ${EndIf}
FunctionEnd

Function ChangeWhat
  Pop $0
  SendMessage $Box ${BM_GETCHECK} 0 0 $0
  StrCpy $BoxTicked ""
  ${If} $0 = 1
    StrCpy $BoxTicked 1
  ${EndIf}
  StrCpy $AppOnly $BoxTicked
  Call DrawBox
  Call SayWhat
  System::Call 'user32::SetFocus(p $Box)'
FunctionEnd

Function ShowProgress
  !insertmacro Progress "$Doing ${PRODUCTNAME} ${VERSION}"
FunctionEnd

Function LeaveProgress
  !insertmacro Stopped "${PRODUCTNAME} ${VERSION} wasn't installed"
FunctionEnd

Function ShowFinish
  ${If} $Updating == 1
    Abort
  ${EndIf}
  !insertmacro Say "${PRODUCTNAME} $Done" ""
  !insertmacro Buttons "Open ${PRODUCTNAME}" "Close"
  !insertmacro Page
  ; Close is no failure here
  SetErrorLevel 0
  nsDialogs::Show
FunctionEnd

Function LeaveFinish
  Call RunMainBinary
FunctionEnd

Function un.ShowConfirm
  ${If} $AppOnly == 1
    !insertmacro Say "Remove ${PRODUCTNAME}?" "Your entries stay on your server."
  ${Else}
    !insertmacro Say "Remove ${PRODUCTNAME}?" "Your entries stay in $APPDATA\${PRODUCTNAME}."
  ${EndIf}
  !insertmacro Buttons "Remove" "Cancel"
  !insertmacro Page
  nsDialogs::Show
FunctionEnd

Function un.ShowProgress
  !insertmacro Progress "Removing ${PRODUCTNAME}"
FunctionEnd

Function un.LeaveProgress
  !insertmacro Stopped "${PRODUCTNAME} wasn't removed"
FunctionEnd

Function un.ShowFinish
  ${If} $AppOnly == 1
    !insertmacro Say "${PRODUCTNAME} is removed" "Your entries are still on your server."
  ${Else}
    !insertmacro Say "${PRODUCTNAME} is removed" "Your entries are still in $APPDATA\${PRODUCTNAME}."
  ${EndIf}
  !insertmacro Buttons "Close" ""
  !insertmacro Page
  nsDialogs::Show
FunctionEnd

; Cairn always gets a folder of its own in the one that's chosen
Function ChangeFolder
  Pop $0
  nsDialogs::SelectFolderDialog "Choose a folder for ${PRODUCTNAME}." "$PROGRAMFILES64"
  Pop $6
  ${If} $6 == "error"
    Return
  ${EndIf}
  ; "D:\"
  StrCpy $0 $6 1 -1
  ${If} $0 == "\"
    StrCpy $6 $6 -1
  ${EndIf}
  ${GetFileName} "$6" $0
  ${If} $0 != "${PRODUCTNAME}"
    StrCpy $6 "$6\${PRODUCTNAME}"
  ${EndIf}
  ${If} $6 != "${USUALFOLDER}"
    StrCpy $1 ""
    Call RunFolder
    ${If} $Message != ""
      MessageBox MB_ICONEXCLAMATION|MB_OK "$Message"
      Return
    ${EndIf}
  ${EndIf}
  StrCpy $INSTDIR $6
  ${NSD_SetText} $FolderText "Installs in $INSTDIR"
FunctionEnd

; Runs folder.ps1 for the folder $6, with the switch in $1 or without one. On failure $Message is
; what it said.
Function RunFolder
  InitPluginsDir
  File "/oname=$PLUGINSDIR\folder.ps1" "${FOLDERSCRIPT}"
  StrCpy $2 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive'
  StrCpy $2 '$2 -ExecutionPolicy Bypass -File "$PLUGINSDIR\folder.ps1" -Folder "$6" $1${FOLDEROWNER}'
  Call Run
  ${If} $0 != 0
  ${AndIf} $Message == ""
    StrCpy $Message "Cairn can't use this folder. Choose another one."
  ${EndIf}
FunctionEnd

; Where the Cairn on this PC is, if there's one: its service says so, or else Windows' list of
; programs. If that folder is gone, for example with its drive, this can be a new one.
Function FindFolder
  StrCpy $HasServer ""
  ; In quotes: "D:\Cairn\server-a\cairn-server.exe"
  ReadRegStr $0 ${SERVICEROOT} "${SERVICEKEY}" "ImagePath"
  StrCpy $1 $0 "" -27
  ${If} $1 == '\server-a\cairn-server.exe"'
  ${OrIf} $1 == '\server-b\cairn-server.exe"'
    StrCpy $0 $0 -27 1
    StrCpy $HasServer 1
  ${Else}
    ; "D:\Cairn"
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
    StrCpy $0 $0 -1 1
  ${EndIf}
  StrCpy $Installed ""
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\*.*"
    StrCpy $INSTDIR $0
    StrCpy $Installed 1
  ${EndIf}
FunctionEnd

; As the person, not as the admin who approved the installer
Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Cairn closed itself for the update, so it's opened again, whichever way that went
Function .onInstSuccess
  ${If} $Updating == 1
    Call RunMainBinary
  ${EndIf}
FunctionEnd

; What the installer and the uninstaller both need
!macro SharedFunctions un
  ; Shows $Message and stops with exit code 2. The window has room for it, unless it closes now or
  ; isn't there yet.
  Function ${un}Fail
    ${If} ${Silent}
      !insertmacro WriteErrorToConsole "$Message$\r$\n"
    ${ElseIf} $Bar == ""
    ${OrIf} $Updating == 1
      MessageBox MB_ICONSTOP|MB_OK "$Message"
    ${EndIf}
    SetErrorLevel 2
    !if "${un}" == ""
      ${If} $Updating == 1
        ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
          Call RunMainBinary
        ${EndIf}
        Quit
      ${EndIf}
    !endif
    Abort
  FunctionEnd

  ; Which server folder does the service run from?
  Function ${un}FindSlots
    ReadRegStr $0 ${SERVICEROOT} "${SERVICEKEY}" "ImagePath"
    StrCpy $UsedSlot ""
    StrCpy $NewSlot "a"
    ${If} $0 == '"$INSTDIR\server-a\cairn-server.exe"'
      StrCpy $UsedSlot "a"
      StrCpy $NewSlot "b"
    ${ElseIf} $0 == '"$INSTDIR\server-b\cairn-server.exe"'
      StrCpy $UsedSlot "b"
    ${EndIf}
  FunctionEnd

  ; Deletes the folder in $1. A program that just stopped can hold its files a little longer.
  Function ${un}DeleteFolder
    ${For} $2 1 20
      RMDir /r "$1"
      ${IfNot} ${FileExists} "$1\*.*"
        Return
      ${EndIf}
      Sleep 500
    ${Next}
  FunctionEnd

  ; Runs the command in $2. $0 is its exit code; if that isn't 0, $Message is the last line it wrote
  Function ${un}Run
    nsExec::ExecToStack '$2'
    Pop $0
    Pop $Message
    ${If} $0 == 0
      StrCpy $Message ""
      Return
    ${EndIf}
    ${Do}
      StrCpy $3 $Message 1 -1
      ${If} $3 != "$\r"
      ${AndIf} $3 != "$\n"
        ${Break}
      ${EndIf}
      StrCpy $Message $Message -1
    ${Loop}
    StrLen $4 $Message
    ${For} $5 1 $4
      StrCpy $3 $Message 1 -$5
      ${If} $3 == "$\n"
        IntOp $5 $5 - 1
        StrCpy $Message $Message "" -$5
        ${Break}
      ${EndIf}
    ${Next}
  FunctionEnd

  ; Runs setup.mjs from the server folder $1 with the arguments $2. On failure $Message says why.
  Function ${un}RunSetup
    ; A developer's setting for all of Node would reach this one too
    System::Call 'kernel32::SetEnvironmentVariable(t "NODE_OPTIONS", p 0)'
    StrCpy $2 '"$1\node.exe" "$1\app\dist\setup.mjs" $2'
    Call ${un}Run
    ${If} $0 != 0
    ${AndIf} $Message == ""
      StrCpy $Message "Cairn's server couldn't be set up (code $0)."
    ${EndIf}
  FunctionEnd
!macroend
!insertmacro SharedFunctions ""
!insertmacro SharedFunctions "un."

Function .onInit
  !insertmacro SetContext
  StrCpy $PassiveMode 1

  ; Tauri's updater also gives /P, /R and /ARGS, which say nothing more
  StrCpy $Updating ""
  ClearErrors
  ${GetOptions} $CMDLINE "/UPDATE" $0
  ${IfNot} ${Errors}
    StrCpy $Updating 1
  ${EndIf}
  ClearErrors

  ${IfNot} ${AtLeastBuild} 22000
    StrCpy $Message "Cairn needs Windows 11."
    Call Fail
  ${EndIf}

  ; Not empty with /D=, the way to choose a folder without the pages
  ${If} $INSTDIR == ""
    StrCpy $INSTDIR "${USUALFOLDER}"
  ${EndIf}
  Call FindFolder

  ; /APP is the way to tick the box without the pages. Later, it's as it was.
  StrCpy $AppOnly ""
  ${If} $HasServer != 1
    ReadRegDWORD $0 SHCTX "${UNINSTKEY}" "AppOnly"
    ClearErrors
    ${GetOptions} $CMDLINE "/APP" $1
    ${IfNot} ${Errors}
    ${OrIf} $0 == 1
      StrCpy $AppOnly 1
    ${EndIf}
    ClearErrors
  ${EndIf}

  StrCpy $Doing "Installing"
  StrCpy $Done "is installed"
  ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $ExistingVersion != ""
    StrCpy $Doing "Updating to"
    StrCpy $Done "is up to date"
    nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
    Pop $VersionCompareResult
    ${If} $VersionCompareResult = -1
      StrCpy $Message "A newer Cairn is installed."
      Call Fail
    ${EndIf}
  ${EndIf}
FunctionEnd

Function InstallServer
  ; The new server goes next to the one that is running
  Call FindSlots
  StrCpy $1 "$INSTDIR\server-$NewSlot"
  Call DeleteFolder
  ${If} ${FileExists} "$1\*.*"
    StrCpy $Message "Some of Cairn's old files are still in use. Restart this PC, then run the installer again."
    Call Fail
  ${EndIf}
  DetailPrint "Copying the server..."
  SetDetailsPrint none
  SetOutPath "$INSTDIR\server-$NewSlot"
  File /r "${STAGE}\*.*"
  SetOutPath "$INSTDIR"
  SetDetailsPrint both

  DetailPrint "Setting up the server..."
  StrCpy $1 "$INSTDIR\server-$NewSlot"
  StrCpy $2 'install --program "$INSTDIR" --slot $NewSlot'
  Call RunSetup
  ${If} $Message != ""
    ; Look again: only a folder that no service runs from may go
    Call FindSlots
    SetOutPath "$TEMP"
    ${If} $UsedSlot != "a"
      StrCpy $1 "$INSTDIR\server-a"
      Call DeleteFolder
    ${EndIf}
    ${If} $UsedSlot != "b"
      StrCpy $1 "$INSTDIR\server-b"
      Call DeleteFolder
    ${EndIf}
    RMDir "$INSTDIR"
    Call Fail
  ${EndIf}
FunctionEnd

; Sections run in this order. Without WebView2 nothing else is touched.
!include "webview2.nsh"

Section Install
  ; A service in a folder that anyone can write to would give them its rights. Program Files is
  ; closed already.
  ${If} $INSTDIR != "${USUALFOLDER}"
    ${If} $Installed == 1
      StrCpy $1 "-Keep"
      ; Being in it keeps it from being swapped for another one
      SetOutPath "$INSTDIR"
    ${Else}
      StrCpy $1 "-Make"
    ${EndIf}
    StrCpy $6 $INSTDIR
    Call RunFolder
    ${If} $Message != ""
      Call Fail
    ${EndIf}
  ${EndIf}

  ${If} $AppOnly != 1
    Call InstallServer
  ${EndIf}

  ; The desktop app
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  SetOutPath "$INSTDIR"
  File "/oname=${MAINBINARYNAME}.exe" "${MAINBINARYSRCPATH}"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  ${If} $AppOnly == 1
    WriteRegDWORD SHCTX "${UNINSTKEY}" "AppOnly" 1
  ${Else}
    DeleteRegValue SHCTX "${UNINSTKEY}" "AppOnly"
  ${EndIf}
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" $0

  CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
SectionEnd

Function un.onInit
  !insertmacro SetContext
  StrCpy $PassiveMode 1
  ReadRegDWORD $AppOnly SHCTX "${UNINSTKEY}" "AppOnly"
FunctionEnd

Section Uninstall
  ; The service first: if it can't be stopped, everything stays as it is
  Call un.FindSlots
  ${If} $UsedSlot == ""
    ${If} ${FileExists} "$INSTDIR\server-a\node.exe"
      StrCpy $UsedSlot "a"
    ${Else}
      StrCpy $UsedSlot "b"
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\server-$UsedSlot\node.exe"
    StrCpy $1 "$INSTDIR\server-$UsedSlot"
    StrCpy $2 'uninstall --program "$INSTDIR"'
    Call un.RunSetup
    ${If} $Message != ""
      Call un.Fail
    ${EndIf}
  ${EndIf}

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  SetOutPath "$TEMP"
  StrCpy $1 "$INSTDIR\server-a"
  Call un.DeleteFolder
  StrCpy $1 "$INSTDIR\server-b"
  Call un.DeleteFolder
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"

  !insertmacro DeleteAppUserModelId
  !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  DeleteRegKey SHCTX "${UNINSTKEY}"
  ; The app starts itself with Windows under this name
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
SectionEnd
