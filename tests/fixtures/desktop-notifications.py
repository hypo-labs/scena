#!/usr/bin/env python3
"""Test notification service on a disposable D-Bus session (never the host bus)."""
import pathlib
import sys

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

INTERFACE = "org.freedesktop.Notifications"
log_path, ready_path, mode = sys.argv[1:]


class Notifications(dbus.service.Object):
    def __init__(self, bus):
        self.name = dbus.service.BusName(INTERFACE, bus=bus)
        super().__init__(self.name, "/org/freedesktop/Notifications")
        self.notification_id = 0

    @dbus.service.method(INTERFACE, in_signature="", out_signature="as")
    def GetCapabilities(self):
        return ["body", "body-markup", "actions"]

    @dbus.service.method(INTERFACE, in_signature="susssasa{sv}i", out_signature="u")
    def Notify(self, app, replaces, icon, summary, body, actions, hints, expiry):
        self.notification_id += 1
        notification_id = self.notification_id
        with open(log_path, "a", encoding="utf-8") as log:
            log.write("\n".join(["NOTICE", app, summary, body, *actions]) + "\n")

        def respond():
            if mode == "click":
                self.ActionInvoked(notification_id, "default")
            self.NotificationClosed(notification_id, 2)
            return False

        GLib.timeout_add(50, respond)
        return notification_id

    @dbus.service.signal(INTERFACE, signature="us")
    def ActionInvoked(self, notification_id, action):
        pass

    @dbus.service.signal(INTERFACE, signature="uu")
    def NotificationClosed(self, notification_id, reason):
        pass


DBusGMainLoop(set_as_default=True)
loop = GLib.MainLoop()
bus = dbus.SessionBus()
bus.call_on_disconnection(lambda _: loop.quit())
service = Notifications(bus)
pathlib.Path(ready_path).touch()
loop.run()
