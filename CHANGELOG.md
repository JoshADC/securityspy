# Changelog for SecuritySpy Home Assistant Integration

---

**This is a [community fork](https://github.com/JoshADC/securityspy) of the original [briis/securityspy](https://github.com/briis/securityspy) integration.** Versions 1.2.0+ are from this fork.

---

## Version 1.6.0

Release date: unreleased

### Changes

- `NEW`: **Recordings in the media browser** — the *Media* panel has a *SecuritySpy* source. Select a camera and a day to see the motion clips of that day, each with a thumbnail. Folders show the clips in which SecuritySpy found humans, vehicles or animals, and the continuous recordings (one file for each hour). The video plays at full resolution through Home Assistant, so your browser must play the video format of the camera, for example HEVC. Upgrading changes no existing entity.
- `NEW`: **Events card (experimental)** — a dashboard card that shows the motion clips of all cameras in one list, with a player and a live view. Filter the list by time span, by camera and by humans, vehicles, animals or motion only. New clips come into it a few seconds after SecuritySpy closes their file. The live view can change to the camera that detected motion last. The integration adds the card, so you do not need to install it. It is experimental: its options and its appearance can change in a later version. See [docs/events-card.md](docs/events-card.md). Upgrading changes no existing entity or dashboard.

## Version 1.5.0

Release date: `2026-12-29`

### Changes

- `NEW`: **Arrival and departure events** — each camera has an *Object* event entity that fires when SecuritySpy reports a human, vehicle or animal that arrives or departs. Use it to start automations when, for example, a car arrives in the driveway. SecuritySpy sends these events only for cameras with an *arrives* or *departs* trigger in Motion Capture or Actions; if both modes report the same arrival, the event fires once. Upgrading changes no existing entity.
- `FIXED`: **Score sensors could not be graphed** — the *Human Score*, *Vehicle Score* and *Animal Score* sensors reported their value as text, with no unit and no state class, so Home Assistant showed their history as a state timeline instead of a line graph and kept no long-term statistics. They now report a whole number in `%` with the `measurement` state class. The values themselves do not change. A score that cannot be read as a number shows as *unknown*.

  Thanks to @jpettitt for the arrival and departure events, and @nzrutman for the score graphs.

## Version 1.4.5

Release date: `2026-12-22`

### Changes

- `FIXED`: **Wrong detected object** — the *Detected Object* sensor and the motion sensor's `event_object` attribute could name the wrong object. The classification scores were compared as text, so a human score of 7 beat a vehicle score of 61. Trigger reasons with more than one bit (e.g. human and animal movement together) gave `None`, animal movement gave `None`, and a HomeKit trigger gave `Animal`. The scores are now compared as numbers and each movement bit is read on its own. The score values themselves do not change.
- `FIXED`: **Scores from a different camera** — the integration kept one set of scores and one detected object for all cameras. Thus a camera that reported motion could show the last classification from a different camera. Now each camera has its own scores and detected object.
- `FIXED`: **Animal score** — motion and trigger updates did not send the animal score, so the *Animal Score* sensor changed to 0 until the next classification. When the motion stopped, the old animal score stayed. Now the animal score stays with the other scores, and all scores go to 0 when the motion stops.
- `FIXED`: **Deprecation warning on Home Assistant 2026.12** (#14) — Home Assistant logged a warning at startup about how cameras are linked to the NVR, and that link would have stopped working in 2027.12. It is now set the new way. Upgrading changes nothing: cameras stay under the NVR as before.

  Thanks to @jpettitt for the detected object and score fixes, @phnxash for the deprecation fix, and @nedeveritt for the report.

## Version 1.4.4

Release date: `2026-11-04`

### Changes

- `FIXED`: **Integration fails to load on Home Assistant 2026.11** (#10) — Home Assistant 2026.11 removed an internal list that the Fit Snapshots feature read at startup, which stopped setup with `'RestoreStateData' object has no attribute 'last_states'` and left every camera unavailable. Fit Snapshots now uses the new lookup on 2026.11 and the old list on earlier versions, and your switch settings carry over. If Home Assistant changes this again, the switches start off and a warning is logged, rather than the cameras failing to load. Upgrading changes nothing on versions before 2026.11.

  Thanks to @rapamatic for the report.

## Version 1.4.3

Release date: `2026-10-15`

### Changes

- `FIXED`: **Stale PTZ buttons** — buttons for cameras that no longer report PTZ (e.g. after ticking *Disable PTZ* in SecuritySpy) are now removed when the integration reloads, instead of lingering as unavailable. Offline cameras keep theirs. Upgrading changes nothing for a camera that still reports PTZ.

  Thanks to @jpettitt for the fix, and for clearing the old lint findings in the bundled library.

## Version 1.4.2

Release date: `2026-09-21`

### Changes

- `NEW`: **Fit Snapshots switch** — a per-camera switch that requests still images at the camera's native aspect ratio, fitted inside the space Home Assistant asks for, instead of stretched to fill it. Useful for 4:3, portrait, or any camera whose shape differs from its dashboard card.

  Off by default, so **upgrading changes nothing**: every camera keeps requesting exactly what it did before, and a camera only changes shape once you turn its switch on. Wide multi-sensor cameras generally look better left off — filling the card rather than letterboxed into a thin strip.

  Thanks to @jpettitt for the fix and the test scaffold, and to @photonclock for the review that turned it into a per-camera choice.

## Version 1.3.0

Release date: `2026-03-07`

### Changes

- `FIXED`: **Event stream reconnection** — the integration silently stopped receiving events when SecuritySpy restarted or the Mac rebooted. Added a periodic 30-second health check that detects a dead event stream and automatically reconnects. Also fixed the HTTP session not being properly reset after disconnect, which prevented reconnection entirely.
- `FIXED`: **Duplicate cameras** — cameras could appear multiple times in HA when their sequential number changed (e.g., after adding or removing a camera in SecuritySpy). Device identity is now based on the camera name instead of the mutable camera number, so devices stay stable across renumbering.
- `NEW`: **Reconfigure support** — you can now change the host, port, username, password, and SSL setting from the integration's three-dot menu without deleting and re-adding it. Requires Home Assistant 2024.4 or newer.

**Note:** The stable camera identity change means entity unique IDs have changed. After upgrading, you may need to remove the old integration entry and re-add it. Automations referencing old entity IDs will need to be updated.

## Version 1.2.0

Release date: `2026-02-08`

This is the first release of the community fork. It fixes several blocking bugs and adds new features.

### Changes

- `NEW`: **SSL/HTTPS support** — added a "Use SSL" checkbox in the config flow. The original integration only worked over HTTP.
- `NEW`: **Schedule Preset select entity** — new dropdown entity on the NVR device for activating schedule presets (arm/disarm all cameras) from the dashboard or automations.
- `FIXED`: **Schedule preset crash** ([Issue #101](https://github.com/briis/securityspy/issues/101)) — the integration failed to load when SecuritySpy had only one schedule preset. `xmltodict` returns a dict instead of a list for single items.
- `FIXED`: **Vendored pysecspy library** — the abandoned `pysecspy` PyPI package is now bundled directly in `custom_components/securityspy/pysecspy/`, eliminating the external dependency.
- `FIXED`: **HA compatibility** — fixed deprecated `OptionsFlowHandler.__init__` pattern and removed incorrect `@callback` decorator on async method in `button.py`.
- `CHANGED`: Renamed confusing "Disable the RTSP stream" option to "Use snapshot mode instead of RTSP (recommended for HTTPS)".
- `FIXED`: Removed orphaned `enable_disable_camera` service definition.
- `FIXED`: "Max OSX" typo corrected.

---

*Versions below are from the original [briis/securityspy](https://github.com/briis/securityspy) integration.*

---

## Version 1.1.9

Release date: `2024-09-23`

### Changes

- Fixing deprecating warnings occuring in HA 2024.9. Closing Issue [#98](https://github.com/briis/securityspy/issues/98) and [#99](https://github.com/briis/securityspy/issues/99)

## Version 1.1.8

Release date: `2024-01-05`

### Changes

- Fixing errors occuring after upgrading to HA 2024.1. Closing Issue [#52](https://github.com/briis/securityspy/issues/52)

## Version 1.1.7

Release date: 2023-02-04

- `FIXED`: Issue [#47](https://github.com/briis/securityspy/issues/47) Detected integration that called async_setup_platforms. This call has now been replaced by the proper new function.

## Version 1.1.6

Release date: 2023-01-04

- `FIXED`: Moving from deprecated DEVICE_CLASS_* to supported Device Class Enums

## Version 1.1.5

Release date: 2022-08-28

- `NEW`: Added an `event_score_animal` attribute to the binary motion sensor and the detected oject sensor, that shows the percentage probability of the object being an animal. Closing Issue [#42](https://github.com/briis/securityspy/issues/42)
**Please Note:** This attribute will only work if your SecuritySpy version is 5.5.0 or greater. If not on this version, it will always be 0.

## Version 1.1.4

Release date: 2022-05-26

- `NEW`: Added an `event_score_human` and `event_score_vehicle` attributes to the binary motion sensor and the detected oject sensor, that shows the percentage probability of the object being detected. The `event_object` will hold the object that has the highest score of the two, but if you only want to look for a person moving, you can check on the `event_score_human` value. Closing <Issue [#38](https://github.com/briis/securityspy/issues/38)>
- `FIXED`: Fixing deprecated `async_get_registry` for HA 2022.6
- `FIXED`: Issue [#39](https://github.com/briis/securityspy/issues/39) The `event_object` and the scores for Human and Vehicle are now reset when the Motion event ends, that should filter out the wrong reporting.

## Version 1.1.4-beta.2

Release date: 2022-04-18

- `NEW`: Replaced the `event_score` attribute with two new attributes: `event_score_human` and `event_score_vehicle`. The `event_object` will still hold the object that has the highest score of the two, but if you only want to look for a person moving, you can check on the `event_score_human` value.


## Version 1.1.4-beta.1

Release date: 2022-04-17

- `NEW`: Added an `event_score` attribute to the binary motion sensor and the detected oject sensor, that shows the percentage probability of the object being detected. Currently this will only show one score for either Human or Vehicle, depending on which is highest.


## Version 1.1.3

Release date: 2022-04-07

- `FIXED`: Issue [#37](https://github.com/briis/securityspy/issues/37) Ensures that Switches and Sensors are being loaded correctly after upgrade to 2022.4 of Home Assistant.
- `NEW`: Added a new sensor per Camera called `sensor.CAMERA_NAME_detected_object`. On motion detection this will change the state to either `Human` or `Vehicle` if one of these objects are detected. You can use this sensor to only run automations if a Person or a Car is detected on motion.


## Version 1.1.1

Release date: 2021-12-24

- `NEW`: Added 2 more PTZ Buttons
  - `Zoom In` button. When pressing this button the camera will start to zoom in.
  - `Zoom Out` button. When pressing this button the camera will start to zoom out.


## Version 1.1.0

Release date: 2021-12-22

## This release contains BREAKING CHANGES and you will have to re-define most of your settings in the UI and in automations after installation.

### Upgrade Instructions

Due to the many changes and entities that have been removed and replaced, we recommend the following process to upgrade from an earlier Beta or from an earlier release:

- Upgrade the Integration files, either through HACS (Recommended) or by copying the files manually to your custom_components/securityspy directory.
- Restart Home Assistant
- Remove the SecuritySpy Integration by going to the Integrations page, click the 3 dots in the lower right corner of the SecuritySpy Integration and select Delete
- While still on this page, click the + ADD INTEGRATION button in the lower right corner, search for SecuritySpy, and start the installation, supplying your credentials.

### Changes

* `NEW`: Added a new Binary Sensor for each Camera showing if the Camera is updated. This sensor is event driven, so as soon as SecuritySpy flags it as Offline the sensor will update and vice versa.
* `NEW`: Added configuration url for each camera on the *Devices* page, so that you can go directly from here to the Camera Settings page in SecuritySpy
* `NEW`: Added partial support for PTZ. If a camera has PTZ capabilities, the following buttons will be created:
  * `Left` button. When pressing this button the camera will start a left movement.
  * `Right` button. When pressing this button the camera will start a right movement.
  * `Up` button. When pressing this button the camera will start an upwards movement.
  * `Down` button. When pressing this button the camera will start a downwardst movement.
  * `Stop` button. When pressing this button the camera will stop any movement currently in progress.
  * `Presets` buttons. For each Preset defined in SecuritySpy, a button will be created to activate that preset.

* `CHANGED`: Removed the *online* attribute from the Camera Entity, as this is now replaced with the Binary Online sensor.
* `CHANGED`: All entities have been updated to follow a more up to date coding practice for Home Assistant Integrations.

* `FIXED`: Ensuring the Websocket is properly closed before a restart of the Integration.
* `FIXED`: Deprecation warning about `device_state_attributes` start showing up in Home Assistant 2021.12. This is now corrected and moved to the correct type.

## Version 1.1.0-beta.2

Release date: 2021-12-21

* `FIXED`: Ensuring the Websocket is properly closed before a restart of the Integration.
* `FIXED`: Code clean-up.
* `NEW`: Added a new Binary Sensor for each Camera showing if the Camera is updated. This sensor is event driven, so as soon as SecuritySpy flags it as Offline the sensor will update and vice versa.
* `CHANGED`: All entities have been updated to follow a more up to date coding practice for Home Assistant Integrations.


## Version 1.1.0-beta.1

Release date: 2021-12-20

* `NEW`: Added partial support for PTZ. If a camera has PTZ capabilities, the following buttons will be created:
  * `Left` button. When pressing this button the camera will start a left movement.
  * `Right` button. When pressing this button the camera will start a right movement.
  * `Up` button. When pressing this button the camera will start an upwards movement.
  * `Down` button. When pressing this button the camera will start a downwardst movement.
  * `Stop` button. When pressing this button the camera will stop any movement currently in progress.
  * `Presets` buttons. For each Preset defined in SecuritySpy, a button will be created to activate that preset.


* `FIXED`: Deprecation warning about `device_state_attributes` start showing up in Home Assistant 2021.12. This is now corrected and moved to the correct type.

* `NEW`: Added configuration url for each camera on the *Devices* page, so that you can go directly from here to the Camera Settings page in SecuritySpy

* `NEW`: **Breaking Change** As part of Home Assistant 2021.11 a new Entity Category is introduced. This makes it possible to classify an entity as either `config` or `diagnostic`. A `config` entity is used for entities that can change the configuration of a device and a `diagnostic` entity is used for devices that report status, but does not allow changes. These to entity categories have been applied to selected entities in this Integration.<br>
Entities which have the entity_category set:
  * Are not included in a service call targetting a whole device or area.
  * Are, by default, not exposed to Google Assistant or Alexa. **This might be a Breaking Change**
  * Are shown on a separate card on the device configuration page.
  * Do not show up on the automatically generated Lovelace Dashboards. **This might be a Breaking Change**

## Version 1.0.7

Release date: Sepetember 7th, 2021

* `FIX`: Issue #24. Allow requesting a custom snapshot width and height, to support 2021.9 release
* `CHANGED`: Ben from Bensoftware made a change I asked for, so it is now possible to optimize the Binary Motion Sensor, so that we don't need to wait for a file to be written. The sensor now turns on and off much faster, and we don't need specific Capture settings. It requires minimum V5.3.4b3 of SecuritySpy for this work.

## Version 1.0.4

Release date: May 6th, 2021

* `FIX`: If SecuritySpy had only 1 camera attached, the Integration would fail during setup. Issue #21
* `ADDED`: The CLASSIFY event is now also added to the Event Stream, so that this, in combination with the TRIGGER_M event, will ensure we record if a Human or Vehicle is detected. Requires that the `Motion Capture AI Trigger` threshold is set to a value larger than 0 on the *Triggers* Settings tab. See the [README.md](https://github.com/briis/securityspy#capture-image-when-person-is-detected) file for an example of how to make an automation based on this.


## Version 1.0.3

Release date: May 4th, 2021

* `CHANGE`: Modified several files to ensure compatability with 2021.5.x releases
* `CHANGE`: Added **iot_class** to `manifest.json` as per Home Assistant 2021.5 requirements.

## Version 1.0.2

Release date: April 10th, 2021

* `FIXED`: Issues #13 and #14 are fixed with this release. Specific Cameras and switches went off and on, without any actions by the user
* `CHANGE`: Removed all code that would refresh sensors as per a specific timeinterval. All changes are now purely push based.

## Version 1.0.1

Release date: April 9th, 2021

* `ADDED`: If you don't need Audio in the Live Stream, you can remove most of the latency in the stream, by not using the rtsp feed from the Camera. In order to do that, there is now an option in the Config Flow, to *Disable RTSP*. If this box is marked the stream will not use RTSP for streaming - and Audio will not work. If you already have configured the Integration, go to the *Integrations* page, and click OPTIONS on the SecuritySpy widget, then you will have the possibility to change this setting.
* `FIXED`: If there were no Schedule Presets defined on the SecuritySpy Server, the Integration would not install. Fixing issue #16
* `FIXED`: If authentication failed during setup or startup of the Integration it did not return the proper boolean, and did not close the session properly.

## Version 0.9.0 Beta-1

Release date: March 25th, 2021

This is a complete rewrite of the SecuritySpy Integration and the underlying Python IO Library that communicates with SecuritySpy. It is now fully working system, with basic functionality for a Video Surveillance integration.

**If you have already installed the previous version, please de-install it before you install this release.**

* `ADDED`: New push model, that removes the need for polling the SecuritySpy server every 2 seconds. Now data are pushed to HA, whenever a change occur.
* `ADDED`: Binary Motion Sensor, that shows if motion occurs or not. Please note, this will only be activated if the camera is set to record continuosly or on motion. If the AI features are activated in SecuritySpy, there will be an attribute called `event_object` that tells you if a Human or a Vehicle has been detected.
* Also this module is a complete rewrite, so it needs extensive testing. Please report any issues in the Issues log on Github.

As stated above, this is a rudimentary implementation, so if there are features you need, please also open an Issue on Github.