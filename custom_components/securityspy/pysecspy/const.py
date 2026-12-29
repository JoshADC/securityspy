"""Constant definitions for SecSpy Wrapper."""

DEVICE_UPDATE_INTERVAL_SECONDS = 60
WEBSOCKET_CHECK_INTERVAL_SECONDS = 120

CAMERA_MESSAGES = [
    "ARM_A",
    "DISARM_A",
    "ARM_C",
    "DISARM_C",
    "ARM_M",
    "DISARM_M",
]
EVENT_MESSAGES = ["TRIGGER_M", "MOTION", "CLASSIFY", "MOTION_END", "ONLINE", "OFFLINE"]
# Motion Capture and Actions triggers; both carry a trigger reason bitmask.
TRIGGER_MESSAGES = ("TRIGGER_M", "TRIGGER_A")
# A trigger that fires both Motion Capture and Actions comes as a TRIGGER_M and a
# TRIGGER_A line in the same second (seen in SecuritySpy 6.24). So a matching
# arrival or departure from the other mode within this many seconds is the same one.
OBJECT_EVENT_MERGE_SECONDS = 2

RECORDING_TYPE_ACTION = "action"
RECORDING_TYPE_MOTION = "on_motion"
RECORDING_TYPE_CONTINUOUS = "continuous"

RECORDING_MODE_LIST = {
    RECORDING_TYPE_MOTION: "M",
    RECORDING_TYPE_CONTINUOUS: "C",
}

SERVER_ID = "server_id"
SERVER_NAME = "server_name"
