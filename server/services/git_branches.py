"""
Which branches of the kiosk code exist on GitHub, for Settings > System > Update from branch.

The kiosk is offline most of the time, so the list comes from the copy git
keeps locally (refreshed by every Update & Reboot). "Refresh list" asks GitHub
for the current list when there is internet.

The app runs as root but the code folder belongs to the kiosk user, so git
commands run as the folder's owner (otherwise root-owned files in .git would
break the next Update & Reboot).
"""

import os
import shutil
import subprocess
from pathlib import Path

from server.config import BASE_DIR


def _git(*args, timeout=10):
    if not shutil.which('git'):
        raise RuntimeError('git is not installed')
    cmd = ['git', '-C', str(BASE_DIR), *args]
    if hasattr(os, 'geteuid') and os.geteuid() == 0:
        import pwd
        owner = pwd.getpwuid(Path(BASE_DIR).stat().st_uid).pw_name
        if owner != 'root':
            cmd = ['sudo', '-H', '-u', owner, *cmd]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if res.returncode != 0:
        raise RuntimeError((res.stderr or res.stdout or 'git failed').strip().splitlines()[-1][:200])
    return res.stdout


def current():
    """The branch and commit this kiosk is running now."""
    try:
        return {'branch': _git('rev-parse', '--abbrev-ref', 'HEAD').strip(),
                'commit': _git('rev-parse', '--short', 'HEAD').strip()}
    except Exception:
        return {'branch': None, 'commit': None}


def list_branches():
    """Branches on GitHub as last seen by this kiosk, newest first."""
    out = _git('for-each-ref', '--sort=-committerdate',
               '--format=%(refname:short)%09%(committerdate:short)%09%(subject)', 'refs/remotes/origin')
    branches = []
    for line in out.splitlines():
        parts = line.split('\t')
        if len(parts) < 3:
            continue
        name = parts[0].split('/', 1)[1] if '/' in parts[0] else parts[0]
        if name == 'HEAD' or parts[0] == 'origin':
            continue
        branches.append({'name': name, 'date': parts[1], 'subject': parts[2][:80]})
    return branches


INSTALLED_UPDATER = Path('/usr/local/bin/trainingkiosk-update')


def updater_status():
    """Update & Reboot runs a root-owned copy of scripts/update.sh (made by setup_pi.sh).
    If that copy is older than the one in the code, branch choices can be ignored.
    Returns True (same), False (out of date) or None (not a Pi / can't tell)."""
    try:
        return INSTALLED_UPDATER.read_bytes() == (Path(BASE_DIR) / 'scripts' / 'update.sh').read_bytes()
    except OSError:
        return None


def status(refresh=False):
    """Returns {branches, current, error, refreshed, updater_current}. Never raises."""
    result = {'branches': [], 'current': current(), 'error': None, 'refreshed': False,
              'updater_current': updater_status()}
    if refresh:
        try:
            _git('fetch', '--prune', '--quiet', 'origin', timeout=40)
            result['refreshed'] = True
        except Exception as e:
            result['error'] = f'Could not reach GitHub ({e}). Showing the last known list.'
    try:
        result['branches'] = list_branches()
    except Exception as e:
        result['error'] = result['error'] or f'Could not read the branch list: {e}'
    return result
