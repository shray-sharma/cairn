# MoodPicker

The five faces for answering a check-in, the same everywhere Cairn asks about mood or shows one.

- **Faces, left to right:** Awful (1), Bad (2), Meh (3), Good (4), Great (5). Each is a filled circle with two eyes and a mouth. Awful has slanted eyes and a deeper frown, and Great an open mouth, so a small face can't be taken for Bad or Good.
- **The drawing**, in a 32-unit viewBox:
  - circle: radius 16, so it fills the box
  - eyes: dots of radius 1.75 at (10.9, 13) and (21.1, 13); Awful's are `M9 14.3l3.8-2M23 14.3l-3.8-2`
  - mouths: `M9.6 24c1.9-5.4 10.9-5.4 12.8 0`, `M10.2 22.6c2.7-3 8.9-3 11.6 0`, `M10.8 21h10.4`, `M10.2 19.8c2.7 3 8.9 3 11.6 0`, `M9.6 18.6h12.8c-.5 3.6-3 5.7-6.4 5.7s-5.9-2.1-6.4-5.7z` (filled)
  - lines: 2.2 with round caps and joins, or 2.6 on a small face (24 px and less)
- **Gray until picked:** the circle is `border-strong`, with the eyes and mouth in `text`. The picked one gets its mood's color (`mood-1` … `mood-5`), with the eyes and mouth in `on-accent`, and so does a recorded mood wherever it's shown. The question never leads the answer that way (owner, 2026-12-22).
- **Gray too where nobody recorded the mood:** at the ends of a scale (Chart), and for the other moods in the desktop's menu that corrects one.
- **Buttons:** the face is the button, with nothing around it: `size-face` (52 px), `size-face-popup` (56) in popups, `size-face-phone` (62) on the phone, smaller where five don't fit with a `space-2` gap. Under the pointer the gray gets a little lighter.
- **Small faces:** 20 px in History's rows and the weekly look-back, 24 on the phone's page of a day, 16 on the chart's axis (18 on the phone) and at a scale's ends.
- **One tap answers.** Selecting a face saves the check-in; there's no separate submit. In the 02:00 check-in, where the mood is optional, it's saved with **Done**.
- **Correcting an answer on the phone** (History): a tap on the check-in opens a sheet with the five faces, the current one selected. A tap on another saves and closes it.
- **Accessibility:** each face is a button labelled with its word ("Awful" … "Great"), grouped as "Mood".
- **In Android notifications**, the faces are drawn on the system's shade, so they're always gray and take the shade's text color (see Platforms).
