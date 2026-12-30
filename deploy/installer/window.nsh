; The installer's window: small, dark and with Cairn's own buttons, as in docs/design-system. NSIS's
; dialog is only the frame. The picture, a title, a line of text and two buttons are in it for good,
; and a page adds what's below them. look.ts makes the colours and the picture.
;
; Sizes are for a screen at 100 %; Px makes them those of this one.

; The same on every page, so that it stays still
!define WIDTH 480
!define HEIGHT 288
!define EDGE 32
!define MARK 56
!define TEXT_LEFT 112
!define TEXT_WIDTH 336
!define TEXT_TOP 60
!define PAGE_TOP 122
!define PAGE_HEIGHT 70
!define CONTROL 36
!define BUTTONS_TOP 220   ; HEIGHT - EDGE - CONTROL
; What a button has around it that isn't shown: Windows draws a frame there
!define FRAME 3

Var Dpi
Var Title      ; the controls
Var Text
Var Bar        ; empty until the progress page is there
Var FontTitle
Var FontBody
Var FontMain   ; a main button's
Var FontOf     ; the button's that is being drawn
Var FontSmall
Var Check      ; how DrawButton draws it: empty for a button, 0 or 1 for a box without or with a tick
Var Box        ; the box to tick, its text, and how far down it is
Var BoxText
Var BoxTop
Var BoxTicked
Var X          ; for the macros
Var Y
Var W
Var H

!macro Px variable size
  IntOp ${variable} ${size} * $Dpi
  IntOp ${variable} ${variable} + 48
  IntOp ${variable} ${variable} / 96
!macroend

!macro Rect x y w h
  !insertmacro Px $X ${x}
  !insertmacro Px $Y ${y}
  !insertmacro Px $W ${w}
  !insertmacro Px $H ${h}
!macroend

; 0x14 is SWP_NOZORDER and SWP_NOACTIVATE
!macro Place control x y w h
  !insertmacro Rect ${x} ${y} ${w} ${h}
  System::Call 'user32::SetWindowPos(p ${control}, p 0, i $X, i $Y, i $W, i $H, i 0x14)'
!macroend

!macro Font variable size weight
  !insertmacro Px $H ${size}
  System::Call 'gdi32::CreateFont(i -$H, i 0, i 0, i 0, i ${weight}, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, t "Segoe UI") p .s'
  Pop ${variable}
!macroend

; A label in the frame. 0x50000080 is WS_CHILD, WS_VISIBLE and SS_NOPREFIX.
!macro Label variable font colour x y w h
  !insertmacro Rect ${x} ${y} ${w} ${h}
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x50000080, i $X, i $Y, i $W, i $H, p $HWNDPARENT, p 0, p 0, p 0) p .s'
  Pop ${variable}
  SendMessage ${variable} ${WM_SETFONT} ${font} 0
  SetCtlColors ${variable} "${colour}" "${COLOUR_BG}"
!macroend

; WS_CLIPCHILDREN: it doesn't draw over what's in it, which would flicker
!macro ClipChildren window
  System::Call 'user32::GetWindowLong(p ${window}, i -16) i .r9'
  IntOp $9 $9 | 0x02000000
  System::Call 'user32::SetWindowLong(p ${window}, i -16, i r9)'
!macroend

!macro Say title text
  SendMessage $Title ${WM_SETTEXT} 0 "STR:${title}"
  SendMessage $Text ${WM_SETTEXT} 0 "STR:${text}"
  ShowWindow $Text ${SW_SHOW}
!macroend

; A page's own part, between the text and the buttons
!macro Page
  nsDialogs::Create 1018
  Pop $0
  SetCtlColors $0 "" "${COLOUR_BG}"
  !insertmacro ClipChildren $0
!macroend

!macro TickPoint call more x y
  !insertmacro Px $W ${x}
  !insertmacro Px $H ${y}
  IntOp $W $W + $X
  IntOp $H $H + $Y
  System::Call 'gdi32::${call}(p r6, i $W, i $H${more})'
!macroend

!macro WindowFunctions un
  ; Draws the button $R0 at $X, $Y, $W, $H (in pixels) with the text $R1: fill $R2, border $R3 and
  ; text colour $R4. Windows 11 has no dark button for a dialog, so it's a picture on one of
  ; Windows' own, which still does the keys and says its name to a screen reader. The corners are
  ; drawn four times as large and scaled down, which makes them smooth. With $Check it's a box to
  ; tick, with its text to the right.
  Function ${un}DrawButton
    ; Hidden first, so that what's behind it is drawn again
    ShowWindow $R0 ${SW_HIDE}
    !insertmacro Px $R5 ${FRAME}
    IntOp $0 $R5 * 2
    IntOp $1 $W + $0      ; with the frame
    IntOp $2 $H + $0
    IntOp $X $X - $R5
    IntOp $Y $Y - $R5
    System::Call 'uxtheme::SetWindowTheme(p $R0, w " ", w " ")'
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $X, i $Y, i $1, i $2, i 0x14)'
    IntOp $3 $R5 + $W
    IntOp $4 $R5 + $H
    System::Call 'gdi32::CreateRectRgn(i $R5, i $R5, i $3, i $4) p .r5'
    System::Call 'user32::SetWindowRgn(p $R0, p r5, i 1)'
    SendMessage $R0 ${WM_SETTEXT} 0 "STR:$R1"

    System::Call 'user32::GetDC(p 0) p .r5'
    System::Call 'gdi32::CreateCompatibleDC(p r5) p .r6'
    System::Call 'gdi32::CreateCompatibleDC(p r5) p .r7'
    IntOp $R6 $1 * 4
    IntOp $R7 $2 * 4
    System::Call 'gdi32::CreateCompatibleBitmap(p r5, i $R6, i $R7) p .r8'
    System::Call 'gdi32::CreateCompatibleBitmap(p r5, i r1, i r2) p .r9'
    System::Call 'gdi32::SelectObject(p r6, p r8) p .s'
    System::Call 'gdi32::SelectObject(p r7, p r9) p .s'
    System::Call 'user32::ReleaseDC(p 0, p r5)'

    ; 8 is NULL_PEN, 18 and 19 are the brush and pen whose colour can be set
    System::Call 'gdi32::GetStockObject(i 8) p .r5'
    System::Call 'gdi32::SelectObject(p r6, p r5)'
    System::Call 'gdi32::GetStockObject(i 18) p .r5'
    System::Call 'gdi32::SelectObject(p r6, p r5)'
    System::Call 'gdi32::SetDCBrushColor(p r6, i ${COLOURREF_BG})'
    ; A shape without a pen ends one pixel early
    IntOp $W $R6 + 1
    IntOp $H $R7 + 1
    System::Call 'gdi32::Rectangle(p r6, i 0, i 0, i $W, i $H)'
    IntOp $X $R5 * 4
    ${If} $Check == ""
      StrCpy $Y $X
      IntOp $W $W - $X
      IntOp $H $H - $X
      !insertmacro Px $4 64  ; 8 px corners: twice the radius, four times as large
    ${Else}
      ; 18 px, halfway down, with 4 px corners
      !insertmacro Px $3 72
      IntOp $W $X + $3
      IntOp $W $W + 1
      IntOp $Y $R7 - $3
      IntOp $Y $Y / 2
      IntOp $H $Y + $3
      IntOp $H $H + 1
      !insertmacro Px $4 32
    ${EndIf}
    System::Call 'gdi32::SetDCBrushColor(p r6, i $R3)'
    System::Call 'gdi32::RoundRect(p r6, i $X, i $Y, i $W, i $H, i r4, i r4)'
    !insertmacro Px $5 4
    IntOp $X $X + $5
    IntOp $Y $Y + $5
    IntOp $W $W - $5
    IntOp $H $H - $5
    IntOp $4 $4 - $5
    IntOp $4 $4 - $5
    System::Call 'gdi32::SetDCBrushColor(p r6, i $R2)'
    System::Call 'gdi32::RoundRect(p r6, i $X, i $Y, i $W, i $H, i r4, i r4)'
    ${If} $Check == 1
      Call ${un}DrawTick
    ${EndIf}

    ; 4 is HALFTONE: it averages
    System::Call 'gdi32::SetStretchBltMode(p r7, i 4)'
    System::Call 'gdi32::SetBrushOrgEx(p r7, i 0, i 0, p 0)'
    System::Call 'gdi32::StretchBlt(p r7, i 0, i 0, i r1, i r2, p r6, i 0, i 0, i $R6, i $R7, i 0x00CC0020)'
    System::Call 'gdi32::SetBkMode(p r7, i 1)'
    System::Call 'gdi32::SetTextColor(p r7, i $R4)'
    System::Call 'gdi32::SelectObject(p r7, p $FontOf) p .r5'
    ; DT_CENTER, DT_VCENTER and DT_SINGLELINE, or without the first
    StrCpy $X 0
    StrCpy $4 0x25
    ${If} $Check != ""
      !insertmacro Px $X 27
      IntOp $X $X + $R5
      StrCpy $4 0x24
    ${EndIf}
    System::Call '*(i $X, i 0, i r1, i r2) p .r3'
    System::Call 'user32::DrawText(p r7, t "$R1", i -1, p r3, i r4)'
    System::Free $3
    System::Call 'gdi32::SelectObject(p r7, p r5)'
    Pop $5
    System::Call 'gdi32::SelectObject(p r7, p r5)'
    Pop $5
    System::Call 'gdi32::SelectObject(p r6, p r5)'
    System::Call 'gdi32::DeleteDC(p r6)'
    System::Call 'gdi32::DeleteDC(p r7)'
    System::Call 'gdi32::DeleteObject(p r8)'

    ; BS_BITMAP and BS_FLAT, and WS_CLIPSIBLINGS: without that one, Windows lets a button draw on what's
    ; around it, and the frame would show. 0xF7 is BM_SETIMAGE.
    System::Call 'user32::GetWindowLong(p $R0, i -16) i .r5'
    IntOp $5 $5 | 0x04008080
    System::Call 'user32::SetWindowLong(p $R0, i -16, i r5)'
    SendMessage $R0 0xF7 0 $9 $5
    ${If} $5 <> 0
      System::Call 'gdi32::DeleteObject(p r5)'
    ${EndIf}
    ShowWindow $R0 ${SW_SHOW}
  FunctionEnd

  ; The tick of a box that starts 1 px ($5) before $X, $Y
  Function ${un}DrawTick
    !insertmacro Px $3 8
    System::Call 'gdi32::CreatePen(i 0, i r3, i ${COLOURREF_ON_ACCENT}) p .r3'
    System::Call 'gdi32::SelectObject(p r6, p r3) p .s'
    IntOp $X $X - $5
    IntOp $Y $Y - $5
    !insertmacro TickPoint MoveToEx ", p 0" 20 36
    !insertmacro TickPoint LineTo "" 30 46
    !insertmacro TickPoint LineTo "" 52 25
    System::Call 'gdi32::SelectObject(p r6, p s)'
    System::Call 'gdi32::DeleteObject(p r3)'
  FunctionEnd

  ; How wide the button with the text $R1 is, in $W: 16 px at each side
  Function ${un}ButtonWidth
    System::Call 'user32::GetDC(p 0) p .r5'
    System::Call 'gdi32::SelectObject(p r5, p $FontOf) p .r6'
    System::Call '*(i, i) p .r7'
    StrLen $8 $R1
    System::Call 'gdi32::GetTextExtentPoint32(p r5, t "$R1", i r8, p r7)'
    System::Call '*$7(i .r8, i)'
    System::Free $7
    System::Call 'gdi32::SelectObject(p r5, p r6)'
    System::Call 'user32::ReleaseDC(p 0, p r5)'
    !insertmacro Px $W 32
    IntOp $W $W + $8
  FunctionEnd

  ; Puts the button $R0 with the text $R1 at the bottom right, ending at $X (in pixels)
  Function ${un}PutButton
    Call ${un}ButtonWidth
    IntOp $X $X - $W
    Push $X
    !insertmacro Px $Y ${BUTTONS_TOP}
    !insertmacro Px $H ${CONTROL}
    Call ${un}DrawButton
    EnableWindow $R0 1
    Pop $X
  FunctionEnd

  ; NSIS's own two: $R8 is the main one, $R9 the quiet one, empty for none
  Function ${un}Buttons
    IntOp $0 ${WIDTH} - ${EDGE}
    !insertmacro Px $X $0
    GetDlgItem $R0 $HWNDPARENT 1
    StrCpy $R1 $R8
    StrCpy $R2 ${COLOURREF_ACCENT}
    StrCpy $R3 ${COLOURREF_ACCENT}
    StrCpy $R4 ${COLOURREF_ON_ACCENT}
    StrCpy $FontOf $FontMain
    Call ${un}PutButton
    System::Call 'user32::SetFocus(p $R0)'

    GetDlgItem $R0 $HWNDPARENT 2
    ${If} $R9 == ""
      ShowWindow $R0 ${SW_HIDE}
    ${Else}
      !insertmacro Px $0 4
      IntOp $X $X - $0
      StrCpy $R1 $R9
      StrCpy $R2 ${COLOURREF_BG}
      StrCpy $R3 ${COLOURREF_BG}
      StrCpy $R4 ${COLOURREF_TEXT_MUTED}
      StrCpy $FontOf $FontBody
      Call ${un}PutButton
    ${EndIf}
    Call ${un}AllowClose
  FunctionEnd

  ; The X in the title bar, which NSIS turns off while it works. 0xF060 is SC_CLOSE.
  Function ${un}AllowClose
    System::Call 'user32::GetSystemMenu(p $HWNDPARENT, i 0) p .r0'
    System::Call 'user32::EnableMenuItem(p r0, i 0xF060, i 0)'
  FunctionEnd

  Function ${un}HideButtons
    GetDlgItem $0 $HWNDPARENT 1
    ShowWindow $0 ${SW_HIDE}
    GetDlgItem $0 $HWNDPARENT 2
    ShowWindow $0 ${SW_HIDE}
  FunctionEnd

  ; The frame, once, before the first page
  Function ${un}Window
    System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .s'
    Pop $Dpi
    StrCpy $Bar ""
    StrCpy $Check ""

    ; A dark title bar in the window's colour: 20 is DWMWA_USE_IMMERSIVE_DARK_MODE, 35 is
    ; DWMWA_CAPTION_COLOR
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, *i ${COLOURREF_BG}, i 4)'
    SetCtlColors $HWNDPARENT "" "${COLOUR_BG}"
    !insertmacro ClipChildren $HWNDPARENT

    ; Back is never used, and NSIS would show it again after an error
    GetDlgItem $0 $HWNDPARENT 3
    System::Call 'user32::DestroyWindow(p r0)'

    ; Everything NSIS has in it but the two buttons and the place for the page
    System::Call 'user32::GetWindow(p $HWNDPARENT, i 5) p .r0'
    ${DoWhile} $0 P<> 0
      System::Call 'user32::GetDlgCtrlID(p r0) i .r1'
      ${If} $1 <> 1
      ${AndIf} $1 <> 2
        ShowWindow $0 ${SW_HIDE}
      ${EndIf}
      System::Call 'user32::GetWindow(p r0, i 2) p .r0'
    ${Loop}

    ; A page's own part gets its size from this
    GetDlgItem $0 $HWNDPARENT 1018
    !insertmacro Place $0 0 ${PAGE_TOP} ${WIDTH} ${PAGE_HEIGHT}

    ; The size: what Windows puts around the window comes on top
    System::Call '*(i, i, i, i) p .r0'
    System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r0)'
    System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
    System::Call 'user32::GetClientRect(p $HWNDPARENT, p r0)'
    System::Call '*$0(i, i, i .r5, i .r6)'
    !insertmacro Rect 0 0 ${WIDTH} ${HEIGHT}
    IntOp $W $W - $5
    IntOp $W $W + $3
    IntOp $W $W - $1
    IntOp $H $H - $6
    IntOp $H $H + $4
    IntOp $H $H - $2

    ; In the middle of the screen, a little higher. Hidden until its first page is there.
    ; 0x30 is SPI_GETWORKAREA
    System::Call 'user32::SystemParametersInfo(i 0x30, i 0, p r0, i 0)'
    System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
    System::Free $0
    IntOp $X $1 + $3
    IntOp $X $X - $W
    IntOp $X $X / 2
    IntOp $Y $4 - $2
    IntOp $Y $Y - $H
    IntOp $Y $Y * 2
    IntOp $Y $Y / 5
    IntOp $Y $Y + $2
    System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i $X, i $Y, i $W, i $H, i 0x14)'

    !insertmacro Font $FontTitle 18 600
    !insertmacro Font $FontBody 14 400
    !insertmacro Font $FontMain 14 600
    !insertmacro Font $FontSmall 13 400
    !insertmacro Label $Title $FontTitle ${COLOUR_TEXT} ${TEXT_LEFT} 30 ${TEXT_WIDTH} 26
    !insertmacro Label $Text $FontBody ${COLOUR_TEXT_SOFT} ${TEXT_LEFT} ${TEXT_TOP} ${TEXT_WIDTH} 42

    ; Cairn's mark, scaled down smoothly
    InitPluginsDir
    File "/oname=$PLUGINSDIR\mark.bmp" "${LOOK}\mark.bmp"
    !insertmacro Rect ${EDGE} ${EDGE} ${MARK} ${MARK}
    ; 0x5000000E is WS_CHILD, WS_VISIBLE and SS_BITMAP
    System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x5000000E, i $X, i $Y, i $W, i $H, p $HWNDPARENT, p 0, p 0, p 0) p .r0'
    SetCtlColors $0 "" "${COLOUR_BG}"
    System::Call 'user32::GetDC(p 0) p .r3'
    System::Call 'gdi32::CreateCompatibleDC(p r3) p .r4'
    System::Call 'gdi32::CreateCompatibleDC(p r3) p .r5'
    ; 0x10 is LR_LOADFROMFILE
    System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\mark.bmp", i 0, i 192, i 192, i 0x10) p .r6'
    System::Call 'gdi32::CreateCompatibleBitmap(p r3, i $W, i $H) p .r7'
    System::Call 'gdi32::SelectObject(p r4, p r6) p .r8'
    System::Call 'gdi32::SelectObject(p r5, p r7) p .r9'
    System::Call 'gdi32::SetStretchBltMode(p r5, i 4)'
    System::Call 'gdi32::SetBrushOrgEx(p r5, i 0, i 0, p 0)'
    System::Call 'gdi32::StretchBlt(p r5, i 0, i 0, i $W, i $H, p r4, i 0, i 0, i 192, i 192, i 0x00CC0020)'
    System::Call 'gdi32::SelectObject(p r4, p r8)'
    System::Call 'gdi32::SelectObject(p r5, p r9)'
    System::Call 'gdi32::DeleteDC(p r4)'
    System::Call 'gdi32::DeleteDC(p r5)'
    System::Call 'user32::ReleaseDC(p 0, p r3)'
    System::Call 'gdi32::DeleteObject(p r6)'
    SendMessage $0 ${STM_SETIMAGE} ${IMAGE_BITMAP} $7
  FunctionEnd
!macroend

; The page while it works: what it's doing in the text's place, and a thin bar under it
!macro ProgressFunctions un
  Function ${un}Progress
    Call ${un}HideButtons
    ShowWindow $Text ${SW_HIDE}
    FindWindow $0 "#32770" "" $HWNDPARENT
    SetCtlColors $0 "" "${COLOUR_BG}"
    !insertmacro ClipChildren $0
    !insertmacro Place $0 ${TEXT_LEFT} ${TEXT_TOP} ${TEXT_WIDTH} 48
    ; On to the last page when it's done
    SetAutoClose true
    ; NSIS's icon
    GetDlgItem $1 $0 1031
    ShowWindow $1 ${SW_HIDE}
    GetDlgItem $1 $0 1006
    SendMessage $1 ${WM_SETFONT} $FontBody 0
    SetCtlColors $1 "${COLOUR_TEXT_SOFT}" "${COLOUR_BG}"
    !insertmacro Place $1 0 0 ${TEXT_WIDTH} 20
    GetDlgItem $Bar $0 1004
    System::Call 'uxtheme::SetWindowTheme(p $Bar, w " ", w " ")'
    ; Its classic frame: WS_BORDER, and WS_EX_CLIENTEDGE and WS_EX_STATICEDGE
    System::Call 'user32::GetWindowLong(p $Bar, i -16) i .r2'
    IntOp $2 $2 & 0xFF7FFFFF
    System::Call 'user32::SetWindowLong(p $Bar, i -16, i r2)'
    System::Call 'user32::GetWindowLong(p $Bar, i -20) i .r2'
    IntOp $2 $2 & 0xFFFDFDFF
    System::Call 'user32::SetWindowLong(p $Bar, i -20, i r2)'
    ; PBM_SETBARCOLOR and PBM_SETBKCOLOR
    SendMessage $Bar 0x409 0 ${COLOURREF_ACCENT}
    SendMessage $Bar 0x2001 0 ${COLOURREF_DIVIDER}
    !insertmacro Place $Bar 0 32 ${TEXT_WIDTH} 4
  FunctionEnd

  ; It stopped halfway: says why, which is $Message or what NSIS wrote last
  Function ${un}Stopped
    FindWindow $0 "#32770" "" $HWNDPARENT
    ${If} $Message == ""
      GetDlgItem $1 $0 1006
      System::Call 'user32::GetWindowText(p r1, t .s, i ${NSIS_MAX_STRLEN})'
      Pop $Message
    ${EndIf}
    ShowWindow $0 ${SW_HIDE}
    ; Up to five lines
    !insertmacro Place $Text ${TEXT_LEFT} ${TEXT_TOP} ${TEXT_WIDTH} 104
    SendMessage $Text ${WM_SETTEXT} 0 "STR:$Message"
    ShowWindow $Text ${SW_SHOW}
    ; Only Cancel ends it now
    IntOp $0 ${WIDTH} - ${EDGE}
    !insertmacro Px $X $0
    GetDlgItem $R0 $HWNDPARENT 2
    StrCpy $R1 "Close"
    StrCpy $R2 ${COLOURREF_SURFACE_RAISED}
    StrCpy $R3 ${COLOURREF_BORDER_STRONG}
    StrCpy $R4 ${COLOURREF_TEXT}
    StrCpy $FontOf $FontMain
    Call ${un}PutButton
    System::Call 'user32::SetFocus(p $R0)'
    Call ${un}AllowClose
  FunctionEnd
!macroend

!insertmacro WindowFunctions ""
!insertmacro WindowFunctions "un."
!insertmacro ProgressFunctions ""
!insertmacro ProgressFunctions "un."

; NSIS says which of the two it's in
!macro CallHere name
  !ifdef __UNINSTALL__
    Call un.${name}
  !else
    Call ${name}
  !endif
!macroend

!macro Buttons main quiet
  StrCpy $R8 "${main}"
  StrCpy $R9 "${quiet}"
  !insertmacro CallHere Buttons
!macroend

!macro Progress title
  SendMessage $Title ${WM_SETTEXT} 0 "STR:${title}"
  !insertmacro CallHere Progress
!macroend

; For when the page is left, which is also when it stopped halfway
!macro Stopped title
  ${If} ${Abort}
    SendMessage $Title ${WM_SETTEXT} 0 "STR:${title}"
    !insertmacro CallHere Stopped
  ${EndIf}
!macroend

; "Installs in C:\...\Cairn", and Change at the right
!macro FolderRow text change
  !insertmacro Rect ${TEXT_LEFT} 8 260 22
  ${NSD_CreateLabel} $X $Y $W $H "${text}"
  Pop $FolderText
  SendMessage $FolderText ${WM_SETFONT} $FontSmall 0
  SetCtlColors $FolderText "${COLOUR_TEXT_MUTED}" "${COLOUR_BG}"
  ; SS_PATHELLIPSIS, "C:\...\Cairn" where it's too long, and SS_NOPREFIX
  ${NSD_AddStyle} $FolderText 0x8080
  ${NSD_CreateButton} 0 0 10 10 "Change"
  Pop $R0
  ${NSD_OnClick} $R0 ${change}
  StrCpy $R1 "Change"
  StrCpy $FontOf $FontBody
  Call ButtonWidth
  !insertmacro Px $X ${WIDTH}
  !insertmacro Px $0 ${EDGE}
  IntOp $X $X - $0
  IntOp $X $X - $W
  !insertmacro Px $0 16
  IntOp $X $X + $0
  !insertmacro Px $Y 2
  !insertmacro Px $H 30
  StrCpy $R2 ${COLOURREF_BG}
  StrCpy $R3 ${COLOURREF_BG}
  StrCpy $R4 ${COLOURREF_TEXT_SOFT}
  Call DrawButton
!macroend

; A box to tick, `top` px down: $BoxTicked is 1 or empty. `changed` is called when that changes.
!macro CheckRow text top changed
  StrCpy $BoxText "${text}"
  !insertmacro Px $BoxTop ${top}
  ; BS_AUTOCHECKBOX that looks like a button, so that it can have a picture: WS_CHILD, WS_VISIBLE,
  ; WS_TABSTOP and BS_PUSHLIKE
  nsDialogs::CreateControl BUTTON 0x50011003 0 0 0 10 10 "${text}"
  Pop $Box
  ${If} $BoxTicked == 1
    SendMessage $Box ${BM_SETCHECK} 1 0
  ${EndIf}
  ${NSD_OnClick} $Box ${changed}
  Call DrawBox
!macroend

Function DrawBox
  StrCpy $R0 $Box
  StrCpy $R1 $BoxText
  StrCpy $FontOf $FontBody
  Call ButtonWidth
  !insertmacro Px $X ${TEXT_LEFT}
  StrCpy $Y $BoxTop
  !insertmacro Px $H 30
  StrCpy $R4 ${COLOURREF_TEXT}
  ${If} $BoxTicked == 1
    StrCpy $Check 1
    StrCpy $R2 ${COLOURREF_ACCENT}
    StrCpy $R3 ${COLOURREF_ACCENT}
  ${Else}
    StrCpy $Check 0
    StrCpy $R2 ${COLOURREF_SURFACE_RAISED}
    StrCpy $R3 ${COLOURREF_BORDER_CONTROL}
  ${EndIf}
  Call DrawButton
  StrCpy $Check ""
FunctionEnd
