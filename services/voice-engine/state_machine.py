from __future__ import annotations

from enum import Enum


class VoiceState(str, Enum):
    IDLE = "IDLE"
    CONNECTING = "CONNECTING"
    LISTENING = "LISTENING"
    SPEECH_DETECTED = "SPEECH_DETECTED"
    TRANSCRIBING = "TRANSCRIBING"
    UNDERSTANDING = "UNDERSTANDING"
    RETRIEVING = "RETRIEVING"
    VERIFYING = "VERIFYING"
    SPEAKING = "SPEAKING"
    INTERRUPTED = "INTERRUPTED"
    ERROR = "ERROR"


ALLOWED_TRANSITIONS: dict[VoiceState, set[VoiceState]] = {
    VoiceState.IDLE: {VoiceState.CONNECTING, VoiceState.LISTENING, VoiceState.ERROR},
    VoiceState.CONNECTING: {VoiceState.LISTENING, VoiceState.IDLE, VoiceState.ERROR},
    VoiceState.LISTENING: {
        VoiceState.SPEECH_DETECTED,
        VoiceState.TRANSCRIBING,
        VoiceState.UNDERSTANDING,
        VoiceState.SPEAKING,
        VoiceState.IDLE,
        VoiceState.ERROR,
    },
    VoiceState.SPEECH_DETECTED: {
        VoiceState.TRANSCRIBING,
        VoiceState.LISTENING,
        VoiceState.INTERRUPTED,
        VoiceState.IDLE,
        VoiceState.ERROR,
    },
    VoiceState.TRANSCRIBING: {
        VoiceState.UNDERSTANDING,
        VoiceState.LISTENING,
        VoiceState.INTERRUPTED,
        VoiceState.IDLE,
        VoiceState.ERROR,
    },
    VoiceState.UNDERSTANDING: {
        VoiceState.RETRIEVING,
        VoiceState.VERIFYING,
        VoiceState.SPEAKING,
        VoiceState.LISTENING,
        VoiceState.INTERRUPTED,
        VoiceState.ERROR,
    },
    VoiceState.RETRIEVING: {
        VoiceState.VERIFYING,
        VoiceState.SPEAKING,
        VoiceState.LISTENING,
        VoiceState.INTERRUPTED,
        VoiceState.ERROR,
    },
    VoiceState.VERIFYING: {
        VoiceState.SPEAKING,
        VoiceState.LISTENING,
        VoiceState.INTERRUPTED,
        VoiceState.ERROR,
    },
    VoiceState.SPEAKING: {
        VoiceState.LISTENING,
        VoiceState.SPEECH_DETECTED,
        VoiceState.INTERRUPTED,
        VoiceState.IDLE,
        VoiceState.ERROR,
    },
    VoiceState.INTERRUPTED: {
        VoiceState.LISTENING,
        VoiceState.SPEECH_DETECTED,
        VoiceState.TRANSCRIBING,
        VoiceState.IDLE,
        VoiceState.ERROR,
    },
    VoiceState.ERROR: {VoiceState.IDLE, VoiceState.CONNECTING, VoiceState.LISTENING},
}


class VoiceStateMachine:
    def __init__(self, initial: VoiceState = VoiceState.IDLE) -> None:
        self.state: VoiceState = initial

    def transition(self, target: VoiceState, *, force: bool = False) -> tuple[VoiceState, VoiceState]:
        prev = self.state
        if target == prev:
            return prev, target
        if not force and target not in ALLOWED_TRANSITIONS.get(prev, set()):
            raise ValueError(f"Illegal voice state transition: {prev.value} -> {target.value}")
        self.state = target
        return prev, target
