"""Account Quotas: no agent tools or hooks.

The UI is desktop/plugin.js and the backend is dashboard/plugin_api.py. This module makes the folder
a loadable plugin that ``hermes plugins enable`` can address.
"""


def register(ctx):
    pass
