!macro customInstall
  nsExec::ExecToStack 'cmd /C node --version'
  Pop $0
  Pop $1
  ${If} $0 == 0
    MessageBox MB_YESNO|MB_ICONQUESTION "Node.js ($1) was detected on your system. Would you like to enable the Node.js and npm sidebars?" IDYES enable_node_sidebar IDNO skip_node_sidebar
    enable_node_sidebar:
      FileOpen $2 "$INSTDIR\resources\config.json" w
      FileWrite $2 '{"node": true}$\r$\n'
      FileClose $2
      Goto done_node_detect
    skip_node_sidebar:
      FileOpen $2 "$INSTDIR\resources\config.json" w
      FileWrite $2 '{"node": false}$\r$\n'
      FileClose $2
    done_node_detect:
  ${EndIf}
!macroend
