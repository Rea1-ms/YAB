; Capture only the wizard's own modal dialog and button. Never sample the
; desktop surface. A failed capture keeps all three fields invalid for retry.
Var sampleBody
Var sampleFooter
Var sampleButton
Var buttonWitness
Var sampleAttempts
Var sampleTheme
Var samplePosted

!macro previewPixels HWND X Y OUTPUT SECOND
  System::Call 'user32::GetClientRect(p ${HWND}, @r3) i.r4'
  ${if} $4 != 0
    System::Call '*$3(i, i, i.r4, i.r5)'
    System::Call 'user32::GetDC(p ${HWND}) p.r6'
    ${if} $6 P<> 0
      System::Call 'gdi32::CreateCompatibleDC(p r6) p.r7'
      ${if} $7 P<> 0
        System::Call 'gdi32::CreateCompatibleBitmap(p r6, i r4, i r5) p.r8'
        ${if} $8 P<> 0
          System::Call 'gdi32::SelectObject(p r7, p r8) p.r9'
          ${if} $9 P<> 0
            System::Call 'user32::PrintWindow(p ${HWND}, p r7, i 3) i.r4'
            ${if} $4 != 0
              System::Call 'gdi32::GetPixel(p r7, i ${X}, i ${Y}) i.r4'
              StrCpy ${OUTPUT} $4
              !if "${SECOND}" != ""
                IntOp $5 $5 - 5
                System::Call 'gdi32::GetPixel(p r7, i 5, i r5) i.r4'
                StrCpy ${SECOND} $4
              !endif
            ${endif}
            System::Call 'gdi32::SelectObject(p r7, p r9)'
          ${endif}
          System::Call 'gdi32::DeleteObject(p r8)'
        ${endif}
        System::Call 'gdi32::DeleteDC(p r7)'
      ${endif}
      System::Call 'user32::ReleaseDC(p ${HWND}, p r6)'
    ${endif}
  ${endif}
!macroend

!macro failSample CODE
  FileWriteUTF16LE $report "sample-failure=${CODE}$\r$\n"
  !ifdef YAB_WARNING_PREVIEW
    ; Quit inside a nested MessageBox leaves the warning's modal loop live.
    ; End only this preview's dialog. Its caller then exits with a failed trace.
    System::Call 'user32::GetWindowThreadProcessId(p r0, p 0) i.r8'
    System::Call 'kernel32::GetCurrentThreadId() i.r9'
    ${if} $8 != $9
      Return
    ${endif}
    StrCpy $samplePosted 1
    StrCpy $sampleFailure ${CODE}
    System::Call 'user32::EndDialog(p r0, p $expectedButton) i.r9'
    FileWriteUTF16LE $report "ended=$9$\r$\n"
    Return
  !else
    FileClose $report
    SetErrorLevel ${CODE}
    Quit
  !endif
!macroend

!macro sampleModal SUFFIX EXPECTED
  ${if} $samplePosted == 1
    Return
  ${endif}
  IntOp $sampleAttempts $sampleAttempts + 1
  System::Call 'user32::GetActiveWindow() p.r3'
  SendMessage $0 0x8546 0 0 $4
  System::Call 'user32::RedrawWindow(p r0, p 0, p 0, i 0x185) i.r5'
  FileWriteUTF16LE $report "sample${SUFFIX}=$sampleAttempts,dialog=$0,active=$3,initial=$4,redraw=$5$\r$\n"
  ${if} $3 P<> $0
    ${if} $sampleAttempts < 10
      Return
    ${endif}
    !insertmacro failSample 19
  ${endif}
  ${if} $5 == 0
  ${orIf} $4 != ${EXPECTED}
    !insertmacro failSample 20
  ${endif}
  StrCpy $sampleBody -1
  StrCpy $sampleFooter -1
  StrCpy $sampleButton -1
  StrCpy $buttonWitness -1
  !insertmacro previewPixels r0 5 5 $sampleBody $sampleFooter
  !insertmacro previewPixels r1 8 7 $sampleButton $buttonWitness
  IntOp $3 $sampleBody | $sampleFooter
  IntOp $6 $sampleButton | $buttonWitness
  System::Call 'user32::GetDlgCtrlID(p r1) i.r4'
  System::Call 'user32::GetWindowLongW(p r1, i -16) i.r5'
  SendMessage $0 0x8546 0 0 $7
  StrCpy $sampleTheme $7
  ; One failed bitmap must not discard evidence from the other surface.
  FileWriteUTF16LE $report "capture${SUFFIX}=$sampleAttempts,$sampleBody,$sampleFooter,$sampleButton,$buttonWitness,$4,$5,$sampleTheme$\r$\n"
  ${if} $3 == 0
  ${orIf} $6 == 0
  ${orIf} $buttonWitness == -1
  ${orIf} $4 <= 0
  ${orIf} $5 == 0
  ${orIf} $sampleBody == -1
  ${orIf} $sampleFooter == -1
  ${orIf} $sampleButton == -1
    FileWriteUTF16LE $report "invalid${SUFFIX}=$sampleBody,$sampleFooter,$sampleButton,$buttonWitness$\r$\n"
    ${if} $sampleAttempts < 10
      Return
    ${endif}
    !insertmacro failSample 19
  ${endif}
  IntOp $5 $5 & 15
  FileWriteUTF16LE $report "control${SUFFIX}=$4,$5$\r$\n"
  FileWriteUTF16LE $report "themed${SUFFIX}=$sampleTheme$\r$\nbody${SUFFIX}=$sampleBody$\r$\nfooter${SUFFIX}=$sampleFooter$\r$\nbutton${SUFFIX}=$sampleButton$\r$\nwitness${SUFFIX}=$buttonWitness$\r$\n"
  ${if} $sampleTheme != ${EXPECTED}
    !insertmacro failSample 20
  ${endif}
!macroend

!macro postPreview HWND MESSAGE WP LP
  System::Call 'user32::PostMessageW(p ${HWND}, i ${MESSAGE}, p ${WP}, p ${LP}) i.r9 ?e'
  Pop $8
  ${if} $9 == 0
    FileWriteUTF16LE $report "PostMessage failed: ${MESSAGE}, error=$8$\r$\n"
    FileClose $report
    SetErrorLevel 18
    Quit
  ${endif}
!macroend
