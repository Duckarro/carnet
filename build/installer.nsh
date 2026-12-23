; File types are registered with the English names of electron-builder.yml: French names when the installer runs in French.
!macro customInstall
  ${If} $LANGUAGE == 1036
    WriteRegStr SHELL_CONTEXT "Software\Classes\Carnet.Document" "" "Document Carnet"
    WriteRegStr SHELL_CONTEXT "Software\Classes\Carnet.Text" "" "Document texte"
    WriteRegStr SHELL_CONTEXT "Software\Classes\Carnet.Markdown" "" "Document Markdown"
    WriteRegStr SHELL_CONTEXT "Software\Classes\Carnet.Log" "" "Fichier journal"
  ${EndIf}
!macroend

; Uninstall cleanup: if the optional local helper that opens Carnet instead of Notepad redirected notepad.exe to this Carnet.exe
; (IFEO "Debugger" value), remove that redirection so Notepad keeps working after uninstall.
!macro customUnInstall
  SetRegView 64
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\notepad.exe" "Debugger"
  StrCmp $0 '"$INSTDIR\Carnet.exe"' 0 carnet_ifeo_done
    DeleteRegValue HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\notepad.exe" "Debugger"
  carnet_ifeo_done:
  SetRegView lastused
!macroend
