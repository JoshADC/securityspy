# SecuritySpy for Home Assistant (Community Fork)

This is a (hopefully!) maintained fork of [briis/securityspy](https://github.com/briis/securityspy), the Home Assistant integration for [Ben Software](https://www.bensoftware.com)'s SecuritySpy surveillance system. The original integration was abandoned by its author. This fork fixes several blocking bugs and adds new features.

**Original author:** [@briis](https://github.com/briis) — thank you for building this integration and open-sourcing it.

## What's Fixed in This Fork

- **SSL/HTTPS support** — the original only worked over HTTP. This fork adds a "Use SSL" checkbox in the config flow, so it works with SecuritySpy's HTTPS web server.
- **Schedule preset crash (Issue [#101](https://github.com/briis/securityspy/issues/101))** — the integration would fail to load if SecuritySpy had only one schedule preset. Fixed.
- **Vendored pysecspy library** — the `pysecspy` dependency (also abandoned) is now bundled directly, so there are no external PyPI dependencies to break.
- **Home Assistant compatibility** — fixed deprecated `OptionsFlowHandler` pattern and incorrect `@callback` decorator that caused warnings on modern HA versions.
- **Schedule Preset select entity** — new dropdown entity on the NVR device that lets you activate schedule presets (arm/disarm all cameras at once) directly from your dashboard or automations.
- **Snapshot mode option** — renamed the confusing "Disable RTSP stream" toggle to "Use snapshot mode instead of RTSP" in the options flow. Snapshot mode is recommended when using HTTPS, since RTSP streams use a separate port that doesn't go through SSL.
- **Automatic reconnection** — the integration now automatically reconnects when SecuritySpy restarts or the Mac reboots. Previously it would silently stop receiving events with no way to recover except reloading.
- **Stable camera identity** — cameras no longer duplicate in HA when their order changes in SecuritySpy (e.g., after adding or removing a camera). Device identity is now based on the camera name instead of the sequential number.
- **Reconfigure support** — you can now change host, port, credentials, and SSL from the integration's three-dot menu without deleting and re-adding it.

## Features

This integration provides the following entity types:

| Entity Type | What It Does |
|-------------|-------------|
| **Camera** | Live RTSP streams or snapshot images (configurable) |
| **Binary Sensor** | Motion detection and online/offline status per camera |
| **Switch** | Arm/disarm motion recording, continuous recording, and actions per camera |
| **Select** | Activate SecuritySpy schedule presets (master arm/disarm across all cameras) |
| **Sensor** | Recording mode status and detected object type per camera |
| **Button** | PTZ controls for cameras with pan/tilt/zoom (untested) |
| **Event** | Humans, vehicles and animals that arrive or depart, per camera |

**Note on live streams:** When using HTTPS, RTSP video streams won't work because RTSP is a separate protocol that uses the HTTP port. Use snapshot mode (JPEG refresh) instead, which works reliably over both HTTP and HTTPS. When using HTTP with RTSP, audio is not available in Home Assistant.

**Note on snapshot aspect ratio:** by default snapshots are stretched to fill the dashboard card, which is what this integration has always done. For a camera you'd rather see at its true shape — a 4:3 or portrait camera in a 16:9 card, say — turn on that camera's *Fit Snapshots* switch (under Configuration on the device page). Wide dual-sensor cameras usually read better left as they are, filling the card rather than letterboxed into a strip.

**Note on PTZ buttons:** SecuritySpy reports PTZ capability from the camera's driver profile, so fixed Reolink, Dahua or ONVIF cameras can get PTZ buttons. For such a camera, tick *Disable PTZ* in SecuritySpy under Settings > Cameras > Device (advanced options), then reload the integration; its buttons are removed automatically.

**Note on arrival and departure events:** each camera has an *Object* event entity (e.g. `event.driveway_object`). It fires `human_arrived`, `vehicle_arrived`, `animal_arrived` or the matching `_departed` type when SecuritySpy triggers on an *arrives* or *departs* trigger. Add these triggers to the camera in SecuritySpy under Settings > Cameras > Motion Capture or Actions. The integration gets the event only while that mode is armed. If both modes report the same arrival, the event fires once.

**Note on recordings:** the *Media* panel in Home Assistant has a *SecuritySpy* source. Select a camera and a day to see the motion clips of that day, each with a thumbnail. Folders show the clips in which SecuritySpy found humans, vehicles or animals, and the continuous recordings (one file for each hour). The list goes back one year, or to the oldest recording that SecuritySpy keeps. SecuritySpy lists a maximum of approximately 10,000 files, so the list is shorter for a camera with more files than that. Home Assistant gets the video from SecuritySpy, so you do not need access to SecuritySpy from outside your network. The video plays at full resolution, so your browser must play the video format of the camera (many cameras use HEVC). All Home Assistant users can see the recordings.

**Events card (experimental):** the integration adds a dashboard card that shows the motion clips of all cameras in one list, with a player and a live view. You do not need to install it. See [Events card](docs/events-card.md) for its options. The card can change in a later version.

## Prerequisites

1. **Enable the Web Server** in SecuritySpy: Settings > Web. Note the port number (default 8000). SSL is now supported.
2. **Add a Web Server User** with *Administrator* privileges, or at minimum *Get Live Video and Images* and *Arm and Disarm, set schedules* privileges. The recordings and the events card also need access to captured footage.
3. SecuritySpy version **5.3.4 or newer** is required.

## Installation

### HACS (Recommended)

1. Open HACS in Home Assistant
2. Click the three-dot menu (top right) > **Custom Repositories**
3. Paste: `https://github.com/JoshADC/securityspy`
4. Select category: **Integration**
5. Click **Add**, then find and install **SecuritySpy for Home Assistant**
6. Restart Home Assistant

### Manual Installation

Copy the `custom_components/securityspy` folder (including the `frontend`, `pysecspy` and `translations` subdirectories) into your Home Assistant `/config/custom_components/` directory and restart.

## Configuration

After installation and restart, go to **Settings > Devices & Services > Add Integration** and search for **SecuritySpy**.

| Field | Description |
|-------|-------------|
| **Host** | IP address of your SecuritySpy Mac (e.g. `192.168.1.10`) |
| **Port** | Web server port (e.g. `8000` or `8001`) |
| **Username** | Web server username |
| **Password** | Web server password |
| **Use SSL** | Check this if your SecuritySpy web server uses HTTPS |

After setup, go to the integration's **Options** to toggle snapshot mode (recommended for HTTPS).

## Schedule Presets

If you have schedule presets configured in SecuritySpy (Settings > Scheduling > Schedule Presets), they will appear as a **Select** entity on the NVR device. You can use this as a master arm/disarm control on your dashboard or in automations:


```yaml
# Example: Arm all cameras at sunset
automation:
  - alias: Arm cameras at sunset
    trigger:
      - platform: sun
        event: sunset
    action:
      - action: select.select_option
        target:
          entity_id: select.securityspy_schedule_preset
        data:
          option: "Armed"
```

(Or just do it the easy way and make your automation in the UI and pick it out of the device list.)
<img width="903" height="351" alt="Screenshot 2026-02-13 at 21 06 24" src="https://github.com/user-attachments/assets/96dc4e4b-3c6b-4369-b7c1-c20c911562c7" />

Getting the state of each camera's "Actions" switch position after arming/disarming them and getting a notification that they all switched as expected has been handy for me. One of the problems I'd been having was my HomeKit setup not always listening to Home Helper, so this gives me some peace of mind that each camera's actions actually changed its state. I vibe-coded that automation too, but would be glad to provide an example if anyone wants it, its all YAML.

## Automation Examples

The following YAML examples are carried over from the original integration and have not been tested with this fork. They should work, but you may prefer to build automations through the Home Assistant UI instead.

### Capture Image When Person Is Detected

```yaml
alias: Capture snapshot when person is detected
trigger:
  - platform: state
    entity_id: binary_sensor.motion_outdoor
    attribute: event_object
    to: Human
action:
  - action: camera.snapshot
    target:
      entity_id: camera.outdoor
    data:
      filename: /config/www/camera_outdoor.jpg
```

### Turn On a Light When a Vehicle Arrives

```yaml
alias: Driveway light on vehicle arrival
triggers:
  - trigger: state
    entity_id: event.driveway_object
    not_from: unavailable
conditions:
  - condition: template
    value_template: "{{ trigger.to_state.attributes.event_type == 'vehicle_arrived' }}"
actions:
  - action: light.turn_on
    target:
      entity_id: light.driveway
```

### Download Video Recording After Motion

```yaml
alias: Download Recording after motion
trigger:
  - platform: state
    entity_id: binary_sensor.motion_outdoor
    from: "on"
    to: "off"
action:
  - action: securityspy.download_latest_motion_recording
    data:
      entity_id: camera.outdoor
      filename: /media/outdoor_latest.m4v
mode: restart
```

## Debug Logging

```yaml
logger:
  default: error
  logs:
    custom_components.securityspy: debug
```

## Known Issues

- **RTSP over HTTPS:** RTSP streams don't work when using SSL because the RTSP URL uses the HTTP port. Use snapshot mode instead.

## Credits

- Original integration by [@briis](https://github.com/briis) ([original repo](https://github.com/briis/securityspy))
- Fork maintained by [@JoshADC](https://github.com/JoshADC)
- Bug fixes and new features developed with assistance from [Claude Code](https://claude.ai/claude-code)
