#!/bin/bash
# Installs the kiosk's own memory stick mounting and turns off the desktop's
# automount popups. Safe to run again. Run on the Pi:  bash scripts/usb-automount/install.sh
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
sudo install -m 755 "$HERE/kiosk-usb-mount" /usr/local/bin/kiosk-usb-mount
sudo install -m 644 "$HERE/kiosk-usb-mount@.service" /etc/systemd/system/kiosk-usb-mount@.service
sudo install -m 644 "$HERE/99-kiosk-usb.rules" /etc/udev/rules.d/99-kiosk-usb.rules
sudo systemctl daemon-reload
sudo udevadm control --reload-rules

# Desktop file manager: don't mount sticks, don't pop up dialogs
for f in "$HOME"/.config/pcmanfm/*/pcmanfm.conf; do
    [ -f "$f" ] || continue
    cp -n "$f" "$f.bak-usb" || true
    sed -i -e 's/^mount_on_startup=.*/mount_on_startup=0/' \
           -e 's/^mount_removable=.*/mount_removable=0/' \
           -e 's/^autorun=.*/autorun=0/' "$f"
    echo "updated $f"
done
echo "Installed. Unplug and replug the memory stick (or reboot)."
