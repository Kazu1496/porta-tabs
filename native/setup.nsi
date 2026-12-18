Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
Name "Porta"
OutFile "Porta-Setup-Windows-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Porta"
AllowSkipFiles off
ShowInstDetails nevershow

!include "MUI2.nsh"
!include "FileFunc.nsh"
!ifndef PORTA_VERSION
  !define PORTA_VERSION "0.0.0"
!endif
!include "x64.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\Porta.Desktop"
!define MUI_ICON "porta.ico"
!define MUI_UNICON "porta.ico"
!define MUI_WELCOMEPAGE_TITLE "Porta のセットアップ"
!define MUI_WELCOMEPAGE_TEXT "このユーザーのスタートメニューに Porta を追加します。$\r$\n$\r$\n起動中の Porta は閉じてください。保存したログイン情報と設定は引き継がれます。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Porta.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Japanese"

Var Pending
Var Previous
Var Updating

!macro CheckClosed
  IfFileExists "$INSTDIR\Porta.exe" 0 closed
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\Porta.exe",i 0x40000000,i 0,p 0,i 3,i 0,p 0)p.r0'
  ${If} $0 P= -1
    MessageBox MB_ICONSTOP "Porta を終了してから、もう一度お試しください。"
    Abort
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'
  closed:
!macroend

Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Windows x64 が必要です。"
    Abort
  ${EndIf}
  SetRegView 64
  ; Never repurpose another folder, including a command line /D override.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Porta"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/PORTAUPDATE=" $1
  ${IfNot} ${Errors}
    StrCmp $1 "${PORTA_VERSION}" 0 wrong_version
    ; The verified download is launched while the previous process exits.
    ; Never perform a silent in-app upgrade into an unregistered folder.
    ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
    StrCmp $0 "$INSTDIR" 0 occupied
    IfFileExists "$INSTDIR\Uninstall.exe" 0 occupied
    StrCpy $Updating 1
    StrCpy $2 100
    wait_for_exit:
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\Porta.exe",i 0x40000000,i 0,p 0,i 3,i 0,p 0)p.r0'
      ${If} $0 P= -1
        Sleep 150
        IntOp $2 $2 - 1
        IntCmp $2 0 occupied occupied wait_for_exit
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
  ClearErrors
  IfFileExists "$INSTDIR\*.*" 0 fresh
    ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
    StrCmp $0 "$INSTDIR" 0 occupied
    IfFileExists "$INSTDIR\Uninstall.exe" ready occupied
  fresh:
    IfFileExists "$SMPROGRAMS\Porta.lnk" occupied ready
  wrong_version:
    MessageBox MB_ICONSTOP "リリースとインストーラーのバージョンが一致しません。更新を中止しました。"
    Abort
  occupied:
    MessageBox MB_ICONSTOP "同名のフォルダーまたはショートカットがあります。既存のファイルは変更していません。"
    Abort
  ready:
    !insertmacro CheckClosed
FunctionEnd

; Match the AppUserModelID of Chromium's visible window to the launcher.
Function StartMenu
  SetOutPath "$INSTDIR"
  ClearErrors
  CreateShortCut "$SMPROGRAMS\Porta.lnk" "$INSTDIR\Porta.exe" "" "$INSTDIR\Porta.exe" 0
  IfErrors fail
  System::Call 'shell32::SHGetPropertyStoreFromParsingName(w "$SMPROGRAMS\Porta.lnk", p 0, i 2, g "${IID_IPropertyStore}", *p .r1)i.r0'
  StrCmp $0 0 0 fail
  System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r2'
  System::Call '*(&w32 "Porta.Desktop")p.r3'
  System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_LPWSTR},,p r3)p.r4'
  ${IPropertyStore::SetValue} $1 '($2,$4).r0'
  ${If} $0 = 0
    ${IPropertyStore::Commit} $1 '().r0'
  ${EndIf}
  ${IUnknown::Release} $1 ""
  System::Free $4
  System::Free $3
  System::Free $2
  StrCmp $0 0 0 fail
  ClearErrors
  Return
  fail:
    SetErrors
FunctionEnd

; The manifest lists only bundled files. Do not recursively delete the
; destination, the build tree or the user's separate browser profile.
!macro RemovePayload
  !include "remove.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
!macroend

Section
  ClearErrors
  CreateDirectory "$LOCALAPPDATA\Programs"
  IfErrors fail
  GetTempFileName $Pending "$LOCALAPPDATA\Programs"
  IfErrors fail
  Delete "$Pending"
  IfErrors fail
  CreateDirectory "$Pending"
  IfErrors fail
  SetOutPath "$Pending"
  IfErrors fail
  File /r "dist\Porta\*"
  IfErrors fail
  WriteUninstaller "$Pending\Uninstall.exe"
  IfErrors fail
  ; NSIS extraction does not preserve the staged Chromium sandbox ACL.
  ; Prepare the new engine and check its UI before replacing any install.
  ExecWait '"$Pending\Porta.exe" --prepare-install' $0
  IfErrors fail
  StrCmp $0 0 0 fail
  SetOutPath "$LOCALAPPDATA\Programs"
  IfFileExists "$INSTDIR\*.*" 0 publish
    GetTempFileName $Previous "$LOCALAPPDATA\Programs"
    IfErrors fail
    Delete "$Previous"
    IfErrors fail
    Rename "$INSTDIR" "$Previous"
    IfErrors fail
  publish:
    Rename "$Pending" "$INSTDIR"
    IfErrors rollback
    Call StartMenu
    IfErrors register_error
    WriteRegStr HKCU "${ARP}" "DisplayName" "Porta"
    WriteRegStr HKCU "${ARP}" "DisplayVersion" "${PORTA_VERSION}"
    WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\Porta.exe,0"
    WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${ARP}" "NoModify" 1
    WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
    IfErrors register_error
    StrCmp $Previous "" done
    Push $INSTDIR
    StrCpy $INSTDIR "$Previous"
    !insertmacro RemovePayload
    Pop $INSTDIR
    Goto done
  register_error:
    SetOutPath "$LOCALAPPDATA\Programs"
    ClearErrors
    Rename "$INSTDIR" "$Pending"
    IfErrors fail
    StrCmp $Previous "" 0 rollback
    Delete "$SMPROGRAMS\Porta.lnk"
    DeleteRegKey HKCU "${ARP}"
  rollback:
    StrCmp $Previous "" fail
    Rename "$Previous" "$INSTDIR"
  fail:
    StrCmp $Pending "" failed
    SetOutPath "$LOCALAPPDATA"
    Push $INSTDIR
    StrCpy $INSTDIR "$Pending"
    !insertmacro RemovePayload
    Pop $INSTDIR
  failed:
    MessageBox MB_ICONSTOP "インストールできませんでした。空き容量と Porta の終了を確認してください。"
    Abort
  done:
    ${If} $Updating == 1
      ExecShell "open" "$INSTDIR\Porta.exe"
    ${EndIf}
SectionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ${If} $INSTDIR != "$LOCALAPPDATA\Programs\Porta"
  ${OrIf} $0 != $INSTDIR
    Abort
  ${EndIf}
  !insertmacro CheckClosed
FunctionEnd

Section "Uninstall"
  SetOutPath "$TEMP"
  Delete "$SMPROGRAMS\Porta.lnk"
  !insertmacro RemovePayload
  DeleteRegKey HKCU "${ARP}"
SectionEnd
