"""
Gamepad handling logic for Linux (Raspberry Pi) using the evdev library.

This module detects USB/Bluetooth gamepads (like the 8BitDo SN30),
listens for button presses, translates raw Linux input events into meaningful
buttons (A, B, X, Y, D-Pad), and manages player sessions (Player 1, Player 2).
"""

import os
import threading
import time
from typing import Dict, Callable, Any, Optional

try:
    import evdev
    from evdev import InputDevice, categorize, ecodes
    EVDEV_AVAILABLE = True
except ImportError:
    EVDEV_AVAILABLE = False
    print("Warning: evdev not installed or not on Linux. Gamepad support disabled.")

class GamepadHandler:
    """
    Manages connections to physical gamepads and broadcasts their button events.
    Handles hot-plugging (disconnecting and reconnecting).
    """
    def __init__(self):
        self.devices: Dict[str, InputDevice] = {}
        self.threads: Dict[str, threading.Thread] = {}
        # Inode of each device node when we started listening; a replugged
        # controller can reuse the same /dev/input/eventN path but gets a new inode
        self.inodes: Dict[str, int] = {}
        self.running = False
        
        # User-defined callback function to receive events
        # e.g., def my_callback(event_type, payload): pass
        self.event_callback: Optional[Callable[[str, Any], None]] = None
        
        # We assign Player 1 to the first controller that presses a button,
        # and Player 2 to the next different controller.
        self.sessions: Dict[int, str] = {1: None, 2: None} # Player ID -> Device Path
        
        # State tracking for long-presses (e.g., holding START to exit)
        self.start_pressed = {}

        # Buttons currently held on each controller, for the SELECT + START
        # "open settings" combo (held together for SETTINGS_COMBO_SECONDS)
        self.held_keys: Dict[str, set] = {}
        self.combo_timers: Dict[str, threading.Timer] = {}
        
        if EVDEV_AVAILABLE:
            self.running = True
            # Start background thread to look for new controllers every few seconds
            self.monitor_thread = threading.Thread(target=self._monitor_devices, daemon=True)
            self.monitor_thread.start()

    def set_callback(self, callback: Callable[[str, Any], None]):
        """Sets the function that will be called when an event happens."""
        self.event_callback = callback

    def _emit(self, event_type: str, payload: Any):
        """Internal helper to trigger the callback if one is set."""
        if self.event_callback:
            self.event_callback(event_type, payload)

    def _monitor_devices(self):
        """Background loop that periodically checks for new gamepads."""
        while self.running:
            try:
                # Drop controllers whose device node vanished or was replaced.
                # (A listener can miss the unplug, which used to leave the path
                # "taken" so a replugged controller at the same path was ignored.)
                for path, dev in list(self.devices.items()):
                    try:
                        same = os.stat(path).st_ino == self.inodes.get(path)
                    except FileNotFoundError:
                        same = False
                    if not same:
                        print(f"Gamepad gone: {dev.name} at {path}", flush=True)
                        try:
                            dev.close()   # wakes the stuck listener thread
                        except Exception:
                            pass
                        self._cleanup_device(path, dev)

                # Find all input devices on the system
                system_devices = [evdev.InputDevice(path) for path in evdev.list_devices()]
                
                # Filter for things that look like gamepads
                for device in system_devices:
                    name_lower = device.name.lower()
                    is_gamepad = any(keyword in name_lower for keyword in 
                                   ['gamepad', 'joystick', 'controller', 'game', '8bitdo', 'snes'])
                    
                    if is_gamepad and device.path not in self.devices:
                        print(f"Gamepad connected: {device.name} at {device.path}", flush=True)
                        self.devices[device.path] = device
                        try:
                            self.inodes[device.path] = os.stat(device.path).st_ino
                        except OSError:
                            self.inodes[device.path] = None
                        
                        # Start a dedicated thread just to listen to this one gamepad
                        t = threading.Thread(target=self._listen_device, args=(device,), daemon=True)
                        self.threads[device.path] = t
                        t.start()
            except Exception as e:
                print(f"Error scanning for devices: {e}")
                
            time.sleep(5.0) # Check again in 5 seconds

    def _identify_player(self, device_path: str) -> Optional[int]:
        """Figures out if this device is Player 1 or Player 2."""
        for player_id, bound_path in self.sessions.items():
            if bound_path == device_path:
                return player_id
        return None

    def _bind_device(self, device_path: str, requested_player: int) -> bool:
        """Assigns a physical device to a logical player slot."""
        if self.sessions.get(requested_player) is None:
            # First check if this device is already bound to someone else
            existing = self._identify_player(device_path)
            if existing and existing != requested_player:
                # Unbind from old slot
                self.sessions[existing] = None
                
            self.sessions[requested_player] = device_path
            return True
        return False

    def _listen_device(self, device: 'InputDevice'):
        """
        The main event loop for a single gamepad.
        Reads raw Linux input events and translates them.
        """
        try:
            # Grab exclusive access to the device so standard Linux doesn't also process it
            device.grab()
        except IOError:
            print(f"Could not grab {device.name}. Is another process using it?", flush=True)
            self._cleanup_device(device.path, device)   # let the next scan retry
            return

        try:
            for event in device.read_loop():
                if not self.running:
                    break
                    
                player_id = self._identify_player(device.path)
                
                if event.type == ecodes.EV_KEY:
                    # Button press/release
                    key_event = categorize(event)
                    self._handle_button(device.path, player_id, key_event)
                    
                elif event.type == ecodes.EV_ABS:
                    # D-pad or Joystick movement
                    self._handle_dpad(device.path, player_id, event)
                    
        except (IOError, ValueError):
            # Device was unplugged (or closed by the monitor)
            print(f"Gamepad disconnected: {device.name}", flush=True)
        except Exception as e:
            print(f"Gamepad listener error on {device.path}: {e}", flush=True)
        finally:
            self._cleanup_device(device.path, device)

    def _cleanup_device(self, path: str, device: Any = None):
        """Cleans up internal state when a device disconnects.

        If `device` is given, only clean up when it is still the device tracked
        at `path` - a replugged controller may already be using the same path.
        """
        current = self.devices.get(path)
        if current is None or (device is not None and current is not device):
            return

        try:
            current.ungrab()
        except Exception:
            pass
        del self.devices[path]
        self.threads.pop(path, None)
        self.inodes.pop(path, None)
        self.held_keys.pop(path, None)
        timer = self.combo_timers.pop(path, None)
        if timer:
            timer.cancel()

        # Free up the player slot if they disconnected
        player_id = self._identify_player(path)
        if player_id:
            self.sessions[player_id] = None
            self._emit('binding_status', {'player': player_id, 'bound': False})

    def _handle_button(self, path: str, player_id: Optional[int], event: Any):
        """Translates raw button codes into standard game actions."""
        # 1 = pressed down, 0 = released up, 2 = held
        if event.keystate not in (0, 1):
            return
            
        is_pressed = (event.keystate == 1)

        # Track held buttons for the SELECT + START settings combo
        held = self.held_keys.setdefault(path, set())
        if is_pressed:
            held.add(event.scancode)
        else:
            held.discard(event.scancode)
        self._update_settings_combo(path)

        # ALWAYS emit the raw event for diagnostics (so the frontend tester can see unknown buttons)
        if is_pressed:
            self._emit('raw_evdev_button', {
                'scancode': event.scancode,
                'path': path
            })
            
        # Default mapping for many generic controllers
        # Map raw codes to standard index: 0=A, 1=B, 2=X, 3=Y
        button_map = {
            288: 0, # X on some controllers
            289: 1, # Y
            290: 2, # B
            291: 3, # A
            # 8BitDo SF30 specific mappings
            304: 3, # A (South)
            305: 2, # B (East)
            307: 0, # X (North)
            308: 1, # Y (West)
        }
        
        special_map = {
            297: 'start',
            314: 'start', # 8BitDo start
            296: 'select',
            315: 'select', # 8BitDo select
            292: 'review_prev', # L bumper
            293: 'skip',        # R bumper
            310: 'review_prev', # 8BitDo L
            311: 'skip'         # 8BitDo R
        }
        
        # Identify the button
        action = None
        button_index = None
        
        if event.scancode in button_map:
            button_index = button_map[event.scancode]
            action = 'answer'
        elif event.scancode in special_map:
            action = special_map[event.scancode]
            
        if not action and not button_index is not None:
            # Unknown button, ignore
            return
            
        # Handle binding (unbound controller pressing a button)
        if not player_id and is_pressed:
            # First button press makes them Player 1, second makes Player 2
            if not self.sessions[1]:
                self._bind_device(path, 1)
                player_id = 1
                self._emit('gamepad_bound', {'player': 1})
            elif not self.sessions[2]:
                self._bind_device(path, 2)
                player_id = 2
                self._emit('gamepad_bound', {'player': 2})
            else:
                # All slots full
                return
                
        if not player_id:
            return # Still not bound, ignore

        # Handle Start button special logic (hold to quit)
        # 'combo' = this START/SELECT is part of SELECT + START, so the page should
        # skip its normal action (going home, starting a game...)
        combo = self._combo_partner_held(path, action)

        if action == 'start':
            if is_pressed:
                self.start_pressed[path] = time.time()
                self._emit('gamepad_start_down', {'player': player_id, 'combo': combo})
            else:
                hold_duration = 0
                if path in self.start_pressed:
                    hold_duration = time.time() - self.start_pressed[path]
                    del self.start_pressed[path]
                self._emit('gamepad_start_up', {'player': player_id, 'hold_duration_ms': int(hold_duration * 1000),
                                                'combo': combo})
            return

        # Handle normal buttons (only trigger on press down, not release)
        if is_pressed:
            self._emit('gamepad_button', {
                'player': player_id,
                'action': action,
                'button_index': button_index,
                'combo': combo
            })

    SELECT_CODES = {296, 315}
    START_CODES = {297, 314}
    SETTINGS_COMBO_SECONDS = 3.0

    def _combo_partner_held(self, path: str, action: Optional[str]) -> bool:
        held = self.held_keys.get(path, set())
        if action == 'start':
            return bool(held & self.SELECT_CODES)
        if action == 'select':
            return bool(held & self.START_CODES)
        return False

    def _update_settings_combo(self, path: str):
        """Start or cancel the timer for SELECT + START held together."""
        held = self.held_keys.get(path, set())
        both = bool(held & self.SELECT_CODES) and bool(held & self.START_CODES)
        timer = self.combo_timers.get(path)
        if both and not timer:
            t = threading.Timer(self.SETTINGS_COMBO_SECONDS, self._fire_settings_combo, args=(path,))
            t.daemon = True
            self.combo_timers[path] = t
            t.start()
        elif not both and timer:
            timer.cancel()
            self.combo_timers.pop(path, None)

    def _fire_settings_combo(self, path: str):
        self.combo_timers.pop(path, None)
        held = self.held_keys.get(path, set())
        if (held & self.SELECT_CODES) and (held & self.START_CODES):
            print(f"Settings combo held on {path}", flush=True)
            self._emit('settings_combo', {'path': path})

    def _handle_dpad(self, path: str, player_id: Optional[int], event: Any):
        """Translates D-Pad (HAT) or left analog stick movement.

        Unbound controllers still send discrete d-pad directions (player=None)
        so menus like the home screen work before anyone has pressed a button.
        Continuous axes (game reticle) are only sent for bound players.
        """

        # We also need to store axes state for smooth reticle movement
        if not hasattr(self, 'axes_state'):
            self.axes_state = {}
            
        if path not in self.axes_state:
            self.axes_state[path] = {'x': 0.0, 'y': 0.0}
            
        direction = None
        state_changed = False
        
        device = self.devices.get(path)
        if not device:
            return
            
        def get_axis_state(code, value):
            try:
                absinfo = device.absinfo(code)
                center = (absinfo.min + absinfo.max) / 2
                threshold = max((absinfo.max - absinfo.min) * 0.2, 0.5) # At least 0.5 for HAT (-1, 0, 1)
                
                if value < center - threshold: return -1.0
                elif value > center + threshold: return 1.0
                else: return 0.0
            except:
                if value < 0: return -1.0
                if value > 0: return 1.0
                return 0.0

        # ALWAYS emit raw axis for diagnostics, plus 'dir' (-1 / 0 / +1) worked out
        # from this controller's own range, so the browser doesn't have to guess
        # (e.g. a 0..255 pad sends 0 for left/up, which looks like "centre" otherwise)
        self._emit('raw_evdev_axis', {
            'axis_code': event.code,
            'value': event.value,
            'dir': int(get_axis_state(event.code, event.value)),
            'path': path
        })

        # ABS_HAT0X / ABS_HAT0Y are the standard D-pad events
        if event.code == ecodes.ABS_HAT0X or event.code == ecodes.ABS_X:
            val = get_axis_state(event.code, event.value)
            if val == -1.0: direction = 'left'
            elif val == 1.0: direction = 'right'
            
            if self.axes_state[path]['x'] != val:
                self.axes_state[path]['x'] = val
                state_changed = True
                
        elif event.code == ecodes.ABS_HAT0Y or event.code == ecodes.ABS_Y:
            val = get_axis_state(event.code, event.value)
            if val == -1.0: direction = 'up'
            elif val == 1.0: direction = 'down'
                
            if self.axes_state[path]['y'] != val:
                self.axes_state[path]['y'] = val
                state_changed = True
                
        if direction:
            # Emit discrete direction for UI navigation
            self._emit('gamepad_dpad', {
                'player': player_id,
                'direction': direction
            })
            
        if state_changed and player_id:
            # Emit continuous axes for game reticle movement
            self._emit('gamepad_axes', {
                'player': player_id,
                'x': self.axes_state[path]['x'],
                'y': self.axes_state[path]['y']
            })

    def shutdown(self):
        """Stops all threads cleanly."""
        self.running = False
