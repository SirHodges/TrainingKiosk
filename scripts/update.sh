#!/bin/bash
# TrainingKiosk Update Script
# Pulls the latest code from Git, updates dependencies, and reboots.

set -e

# Ensure we always reboot on exit
trap '/sbin/reboot' EXIT
trap 'exit 1' TERM INT

# Remove the update flag file
rm -f /tmp/trainingkiosk_update

# Change to the project root directory
PROJECT_DIR="${PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." >/dev/null 2>&1 && pwd)}"
cd "$PROJECT_DIR" || exit 1

# Determine the owner of the project directory to run git/pip as that user
APP_USER=$(stat -c '%U' "$PROJECT_DIR")

echo "Updating TrainingKiosk from repository..."

# Which branch to install: Settings > System > Update from branch (default main).
# A prototype kiosk can follow a test branch; the kiosk in use stays on main.
BRANCH=$(python3 -c 'import json,re,sys; v=json.load(open(sys.argv[1])).get("values",{}).get("system.update_branch","main"); print(v if re.match(r"^[A-Za-z0-9][A-Za-z0-9._/-]*$", v) else "main")' "$PROJECT_DIR/data/settings.json" 2>/dev/null || echo main)
echo "Branch: $BRANCH"

# Force discard any local changes and pull latest
sudo -u "$APP_USER" git fetch origin
if ! sudo -u "$APP_USER" git rev-parse --verify --quiet "origin/$BRANCH" >/dev/null; then
    echo "Branch $BRANCH not found on GitHub, using main"
    BRANCH=main
fi
sudo -u "$APP_USER" git checkout -q -B "$BRANCH" "origin/$BRANCH"
sudo -u "$APP_USER" git reset --hard "origin/$BRANCH"

# Install any new dependencies using venv pip directly (no activate needed)
sudo -H -u "$APP_USER" "$PROJECT_DIR/venv/bin/pip" install -r requirements.txt

echo "Rebooting system in 3 seconds..."
sleep 3
