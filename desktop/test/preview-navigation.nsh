!macro previewNavigate COMMAND
  ; Never advance the test state after a failed post.
  Push $9
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_COMMAND}, p ${COMMAND}, p 0) i.r9'
  StrCmp $9 0 0 +3
    SetErrorLevel 18
    Quit
  Pop $9
!macroend
