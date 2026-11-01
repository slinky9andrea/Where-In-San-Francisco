#!/bin/bash
# Stops the background service and removes it from login items.
LABEL="com.whereinsf.assistant"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Stopped. The app no longer runs in the background."
