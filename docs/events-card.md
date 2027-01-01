# Events card (experimental)

The *SecuritySpy events* card shows the motion clips of all cameras in one list, in time sequence. Use it to look through a night or to compare cameras.

> **This card is experimental.** Its options and its appearance can change in a later version. If you find a problem, open an [issue](https://github.com/JoshADC/securityspy/issues) and give your versions of Home Assistant and SecuritySpy, and your browser.

![The events card with a clip in the player and a filmstrip of clips under it](images/events-card-filmstrip.png)

## Before you start

- The integration adds the card to Home Assistant. You do not need to install it or add a dashboard resource.
- The SecuritySpy web account that the integration uses must have access to captured footage: *Live, Captures* or a higher permission level.
- Set the SecuritySpy Mac to the same time zone as Home Assistant. If the two are different, the times of the clips are wrong, and the integration writes a warning to the log.
- Home Assistant gets the video from SecuritySpy, so you do not need access to SecuritySpy from outside your network. The video plays at full resolution, so your browser must play the video format of the camera (many cameras use HEVC).
- All Home Assistant users who can open the dashboard can see the clips.

## Add the card

1. Open a dashboard and select **Edit**.
2. Select **Add card** and find *SecuritySpy events (experimental)*.
3. Set the options on the edit tab, or in YAML (see [Options](#options)).

If the card is not in the list after an update, load the page again.

## Use the card

- **Time span:** select *Last night*, *Last 12 h*, *Last 24 h* or a day.
- **Event types:** show or hide the clips with humans, vehicles, animals or motion only.
- **Cameras:** the *Cameras* menu shows or hides the clips of each camera.
- **Play:** select a clip. The arrow keys and the previous and next buttons go to the clip before or after it in the list.
- **Auto-advance:** when this is on, the next clip plays when a clip ends.
- **Order:** the order button shows the list oldest first or newest first. The buttons, the arrow keys and auto-advance follow the list.
- **Download:** the download button saves the clip with the file name that SecuritySpy gave it.
- **Live:** shows the live view of a camera. See [Live view](#live-view) for when this button shows.

New clips come into the list a few seconds after SecuritySpy closes their file. This occurs for *Last 12 h* and *Last 24 h*, for *Last night* until 15 minutes after the night ends, and for today. The clip in the player and the position of the list do not change. If auto-advance stopped at the end of the list, the new clip plays.

The thumbnails are the previews that SecuritySpy makes, always 640 × 360 pixels. For a very wide camera they show only part of the picture. The player shows the full picture.

## Options

All options are optional.

```yaml
type: custom:securityspy-events-card
title: Camera events
entities:
  - camera.driveway
  - camera.porch
range: night
order: newest_first
start_with: live
live_camera: camera.driveway
follow_motion: true
```

| Option | Default | Description |
|--------|---------|-------------|
| `title` | none | Title of the card. |
| `entities` | all cameras | List of the SecuritySpy cameras to show. |
| `camera_select` | `true` | Show the *Cameras* menu. |
| `range` | `night` | Time span when the card opens: `night`, `12h` or `24h`. |
| `night_start` | `"18:00"` | Start of *Last night*. |
| `night_end` | `"08:00"` | End of *Last night*. |
| `kinds` | all | List of the event types that show when the card opens: `human`, `vehicle`, `animal`, `motion`. |
| `order` | `oldest_first` | Order of the list: `oldest_first` or `newest_first`. |
| `list_layout` | `auto` | Position of the list: `auto`, `below`, `beside`, `filmstrip` or `popup`. See [Layout](#layout). |
| `start_with` | `newest` | What the player shows when the card opens: `none`, `newest`, `oldest` or `live`. |
| `live_camera` | first camera | Camera of the live view. |
| `camera_view` | `live` | Live view as a stream (`live`) or as a still image that is new every 10 seconds (`auto`). |
| `follow_motion` | `false` | The live view changes to the camera that detected motion last. |
| `follow_motion_timeout` | `120` | Seconds with no motion before the live view goes back. |
| `auto_advance` | `true` | Play the next clip when a clip ends. |
| `muted` | `false` | Play clips without sound. |

With `start_with: newest` or `oldest`, the player opens with that clip, paused: the clip plays when you start it. With `none`, the player stays closed until you select a clip.

With `muted: true`, clips play without sound. When you turn the sound on in the player, it stays on for the next clips. The live view always has no sound.

## Layout

![The events card with the list beside the player](images/events-card-side-list.png)

`list_layout` sets the position of the list:

| Value | Position |
|-------|----------|
| `below` | Under the player. On a wide card (approximately 860 pixels or more), the list has two columns. |
| `beside` | In a column at the right of the player. |
| `filmstrip` | In one row under the player. Scroll it from side to side, or use the mouse wheel. |
| `popup` | In a filmstrip that opens from a button, over the bottom of the player. It closes when you select a clip, and opens again at the same position. |
| `auto` | Under the player, or the layout that gives the larger player when the card has a fixed height. |

The card has a fixed height when you set a number of rows in a sections view, or when it is in a panel view. All parts of the card then stay in that height: the filters go into a *Filters* menu, and the list scrolls in its space. With `auto`, the list is usually beside the player on a wide card, and in a filmstrip on a narrow card. If the player and some rows of the list fit at the full width, the list stays under the player. If less than 200 pixels of height stay for the player, the card uses `popup` when that gives a larger player.

On a card that is less than 360 pixels wide, the controls go into one row with a ⋮ menu. This also occurs in a fixed height when it gives a small player more height. A message, such as "No clips in this time span", then shows in place of the name of the clip.

## Live view

The *Live* button shows when `start_with` is `live`, when you set `live_camera`, or when `follow_motion` is `true`.

`camera_view` is the same option as on the picture entity card. With `auto`, the live view uses less network than the stream.

With `follow_motion: true`:

- The live view changes to the camera that detected motion last, and always shows the stream of that camera.
- When the motion sensor of that camera does not change for `follow_motion_timeout` seconds, the live view goes back to `live_camera`. The time starts again when the motion stops. It also runs while the sensor is on, because a sensor can stay on for hours.
- When the card opens, or when you go back to its page, the live view shows a camera that detected motion in that time.
- A clip that plays does not stop. The *Live* button then opens the camera that detected motion.
- A camera that you hide in the *Cameras* menu does not change the live view.

When Home Assistant starts, or the integration connects again, all motion sensors change at the same time. The card does not count such a change as motion.
