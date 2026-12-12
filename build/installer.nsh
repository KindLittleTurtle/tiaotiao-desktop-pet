!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW TiaotiaoWidenNextButton
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckUserDestination
  !endif
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Function CheckUserDestination
      ${If} $installMode == "CurrentUser"
        Push $0
        ClearErrors
        GetTempFileName $0 "$LOCALAPPDATA"
        ${If} ${Errors}
          Pop $0
          MessageBox MB_OK|MB_ICONSTOP "无法写入当前用户的应用目录。请将安装包复制到个人的“下载”文件夹，再重新运行。$\r$\n$LOCALAPPDATA" /SD IDOK
          SetErrorLevel 5
          Quit
        ${EndIf}
        Delete "$0"
        Pop $0
      ${EndIf}
    FunctionEnd

    Function TiaotiaoWidenNextButton
      Push $0
      Push $1
      Push $2
      Push $3
      Push $4
      Push $5
      Push $6
      Push $7
      Push $8
      Push $9

      GetDlgItem $0 $HWNDPARENT 1 ; Next
      GetDlgItem $1 $HWNDPARENT 3 ; Back
      System::Call '*(i 0, i 0, i 74, i 0) p.r2'
      System::Call 'user32::MapDialogRect(p $HWNDPARENT, p r2) i.r9'
      ${If} $9 != 0
        System::Call '*$2(i, i, i.r7, i)'
        System::Call 'user32::GetWindowRect(p r0, p r2) i.r9'
        ${If} $9 != 0
          System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p r2, i 2) i'
          System::Call '*$2(i.r3, i.r4, i.r5, i.r6)'
          IntOp $8 $5 - $3
          ${If} $8 < $7
            ; Keep the Next right edge fixed and move Back left by the increase.
            IntOp $8 $7 - $8
            IntOp $3 $5 - $7
            IntOp $6 $6 - $4
            System::Call 'user32::SetWindowPos(p r0, p 0, i r3, i r4, i r7, i r6, i 0x14) i'
            System::Call 'user32::GetWindowRect(p r1, p r2) i.r9'
            ${If} $9 != 0
              System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p r2, i 2) i'
              System::Call '*$2(i.r3, i.r4, i, i)'
              IntOp $3 $3 - $8
              System::Call 'user32::SetWindowPos(p r1, p 0, i r3, i r4, i 0, i 0, i 0x15) i'
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Free $2

      Pop $9
      Pop $8
      Pop $7
      Pop $6
      Pop $5
      Pop $4
      Pop $3
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd
  !endif
!macroend

!macro customInit
  ${If} ${Silent}
  ${OrIf} ${isForCurrentUser}
    Call CheckUserDestination
  ${EndIf}
!macroend

!macro customInstall
  ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 != $INSTDIR
  ${OrIfNot} ${FileExists} "$appExe"
  ${OrIfNot} ${FileExists} "$INSTDIR\resources\app.asar"
  ${OrIfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
    MessageBox MB_OK|MB_ICONSTOP "安装未完成。请检查目标目录的写入权限和剩余空间。$\r$\n$INSTDIR" /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend
