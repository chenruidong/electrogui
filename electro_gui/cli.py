"""Launch the local electro_gui application."""
from __future__ import annotations

import argparse
import inspect
import json
import os
from pathlib import Path
import secrets
import socket
import sys
import time
import webbrowser

from . import __version__
from .paths import OUTPUT_ENV, output_root, presentation_dir, unit_notes_dir

DEFAULT_ROOTS = ("/Volumes/T7/engaging-results", "/Volumes/Transfer/engaging_results")
# Set by _restart for the process that replaces this one: {"port": ..., "token": ...}.
RESTART_ENV = "ELECTRO_GUI_RESTART"


def add_arguments(parser):
    parser.add_argument("--version", action="version", version=f"electro_gui {__version__}")
    parser.add_argument("--data-root", action="append", help="Session product root; repeat for multiple roots. Defaults to T7 and Transfer.")
    parser.add_argument("--session-file", action="append", help="Exact assembled <session>_session.nwb; repeat to add sessions.")
    parser.add_argument("--cache-dir", help="Disposable verified stability cache (default: <Dropbox>/projects/electro_gui/output/cache).")
    parser.add_argument("--labels-dir",
                        help="Folder of session labels files (<session>_<name>.json, e.g. analysis_imitation's "
                             "change-of-mind-labels); each is joined onto the session it was made from "
                             "(default: <Dropbox>/projects/electro_gui/output/labels).")
    parser.add_argument("--port", type=int, default=8765, help="Port; 0 chooses a free port (default: %(default)s).")
    parser.add_argument("--host", default="127.0.0.1",
                        help="Interface to listen on (default: loopback only). Use --lan, or e.g. 0.0.0.0, to open it "
                             "from a tablet or phone on the same network; a random access token is then required.")
    parser.add_argument("--lan", action="store_true", help="Shorthand for --host 0.0.0.0 (tablet / phone access, token-protected).")
    parser.add_argument("--token", help="Access token for a non-loopback --host (default: random per launch).")
    ingress = parser.add_mutually_exclusive_group()
    ingress.add_argument("--owner", metavar="LOGIN",
                        help="Tailnet login let in through tailscale serve without a token (default: this node's owner).")
    ingress.add_argument("--tailnet-origin",
                         help="Exact private HTTPS .ts.net origin served directly by Tailscale Serve; loopback only. "
                              "Access follows the tailnet's network permissions, including shared and tagged devices.")
    parser.add_argument("--findings-dir",
                        help="Folder of saved findings (one JSON file and one PNG each), shared by every device that opens "
                             "this server (default: <Dropbox>/projects/electro_gui/output/findings).")
    parser.add_argument("--config-dir", action="append",
                        help="Directory of JSON config files for the Views menu (a deck's electro_gui_configs/, or a folder "
                             "holding decks); repeat for several. Relative to the current directory; a missing one is empty "
                             "(default: <Dropbox>/projects/analysis_imitation/data/output/presentation).")
    parser.add_argument("--result-viewer-url", metavar="URL",
                        help="result-viewer that Open in Result Viewer uses (default: found through the apps dashboard, "
                             "this Mac's first, then another Mac's).")
    parser.add_argument("--apps-dashboard-url", metavar="URL", action="append",
                        help="Apps dashboard asked where result-viewer runs; repeat for several, '' turns the lookup off "
                             "(default: http://127.0.0.1:8790, then http://127.0.0.1:8797).")
    parser.add_argument("--unit-notes-dir", help="Read-only Result Viewer notebooks folder "
                        "(default: $RESULT_VIEWER_DATA/notes or <Dropbox>/projects/result-viewer/data/notes).")
    parser.add_argument("--max-loaded-sessions", type=int, default=16,
                        help="Maximum number of assembled sessions kept loaded in RAM (0 = unlimited; default: %(default)s).")
    parser.add_argument("--no-browser", action="store_true", help="Print the URL without opening a browser.")
    return parser


def _folders(args):
    """The cache, findings and config folders: the flags where given, else the Dropbox defaults (paths.py)."""
    output = output_root()
    if output is None and (args.cache_dir is None or args.findings_dir is None):
        raise SystemExit(f"electro_gui: no Dropbox found for its output folder; set {OUTPUT_ENV} "
                         "or pass --cache-dir and --findings-dir.")
    cache_dir = Path(args.cache_dir).expanduser() if args.cache_dir is not None else output / "cache"
    findings_dir = Path(args.findings_dir).expanduser() if args.findings_dir is not None else output / "findings"
    if args.config_dir is not None:
        config_dirs = args.config_dir
    else:
        config_dirs = [d for d in (presentation_dir(),) if d is not None]
    return cache_dir, findings_dir, config_dirs


def _labels_dir(args):
    """The labels folder: the flag where given, else the Dropbox default; None without either."""
    if args.labels_dir is not None:
        return Path(args.labels_dir).expanduser()
    output = output_root()
    return output / "labels" if output is not None else None


def _labels_option(store_class, args):
    """``labels_dir`` for the session store, or nothing when this imitation_phys predates labels files.

    electro_gui and analysis_imitation are updated separately (the nightly app
    update pulls only this repository), so a newer explorer can meet an older
    loader; it then runs without labels rather than not at all.
    """
    if "labels_dir" in inspect.signature(store_class.__init__).parameters:
        return {"labels_dir": _labels_dir(args)}
    print("electro_gui: this imitation_phys cannot join labels files; update analysis_imitation to use --labels-dir.",
          flush=True)
    return {}


def _store_options(store_class, args):
    """Optional SessionStore keyword arguments supported by this imitation_phys."""
    params = inspect.signature(store_class.__init__).parameters
    options = _labels_option(store_class, args)
    if "max_loaded" in params and getattr(args, "max_loaded_sessions", None) is not None:
        limit = int(args.max_loaded_sessions)
        options["max_loaded"] = None if limit <= 0 else limit
    return options


def run(args):
    # A restart keeps the port (even one --port 0 chose) and the token (even a
    # random one), so open pages and phones reconnect, and opens no browser.
    restart = json.loads(os.environ.pop(RESTART_ENV, "") or "null")
    if restart:
        args.port, args.no_browser = int(restart["port"]), True
    cache_dir, findings_dir, config_dirs = _folders(args)
    from .exports import defer_system_fonts
    owns_mpl_config = "MPLCONFIGDIR" not in os.environ
    defer_system_fonts(cache_dir)
    os.environ.setdefault("MPLCONFIGDIR", str(cache_dir / "matplotlib"))
    from imitation_phys.session_store import SessionStore
    from .result_viewer import DASHBOARD_URLS, ResultViewerFinder
    from .server import Application, Tailnet, attach_access_log, make_server
    roots = args.data_root if args.data_root is not None else DEFAULT_ROOTS
    store = SessionStore(roots=roots, session_files=args.session_file or [], cache_dir=cache_dir,
                         **_store_options(SessionStore, args))
    finder = ResultViewerFinder(args.result_viewer_url,
                                args.apps_dashboard_url if args.apps_dashboard_url is not None else DASHBOARD_URLS)
    notes = Path(args.unit_notes_dir).expanduser() if args.unit_notes_dir is not None else unit_notes_dir()
    application = Application(store, findings_dir=findings_dir, config_dirs=config_dirs,
                              result_viewer=finder, unit_notes_dir=notes, labels_dir=_labels_dir(args))
    host = "0.0.0.0" if args.lan else args.host
    token = args.token  # optional on loopback: tailscale serve lets this node's owner in without one (server.Tailnet)
    if restart and token is None:
        token = restart.get("token")
    if token is None and host not in ("127.0.0.1", "localhost", "::1"):
        token = secrets.token_urlsafe(12)
    for attempt in range(20 if restart else 1):  # the old socket may take a moment to let go
        try:
            server = make_server(application, host=host, port=args.port, token=token,
                                 tailnet=None if args.tailnet_origin else Tailnet(args.owner),
                                 tailnet_origin=args.tailnet_origin)
            break
        except OSError as exc:
            if attempt + 1 < (20 if restart else 1):
                time.sleep(0.5)
                continue
            application.close()
            raise SystemExit(f"Cannot start electro_gui: {exc}. Use --port 0 to choose a free port.") from None
    port = server.server_address[1]

    def warm_catalog():
        try:
            sessions = store.catalog()
            print(f"Found {len(sessions)} assembled sessions. Findings are saved in {application.findings.root}.", flush=True)
            if sessions:
                application.warm_all([s["id"] for s in sessions])
        except Exception as exc:
            # Warm-up is optional. The next open retries the verified read.
            print(f"electro_gui: session warm-up failed: {exc}", file=sys.stderr, flush=True)

    application.warm_executor.submit(warm_catalog)
    attach_access_log(server)  # the tailnet access log, on a registered port only (server.ACCESS_LOG_APPS)
    query = f"?token={token}" if token and not args.tailnet_origin else ""
    specific = host not in ("0.0.0.0", "::", "", "127.0.0.1", "localhost", "::1")
    url = f"http://{host if specific else '127.0.0.1'}:{port}/{query}"
    print(f"electro_gui {__version__}: {url}", flush=True)
    if args.tailnet_origin:
        print(f"  private Tailscale Serve: {args.tailnet_origin}/", flush=True)
    elif token:
        # Bound to one address, only that address answers.
        entries = [e for e in _lan_addresses() if e.split(" ")[0] == host] if specific else _lan_addresses()
        for entry in entries:
            address, _, label = entry.partition(" ")
            print(f"  tablet / phone {label}: http://{address}:{port}/{query}", flush=True)
        print("  Anyone with this URL can read the sessions it serves; stop the server when done.", flush=True)
    if not args.tailnet_origin and host in ("127.0.0.1", "localhost", "::1"):
        print(f"  tailnet: `tailscale serve --bg --https={port} http://127.0.0.1:{port}` lets this node's owner in, "
              "no token needed.", flush=True)
    print("Ctrl-C stops the server.", flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever(poll_interval=.3)
    except KeyboardInterrupt:
        print("\nStopping electro_gui after any active computation finishes.", flush=True)
    finally:
        if getattr(server, "restart_requested", False):
            print("Restart requested: finishing any active computation, then restarting.", flush=True)
        server.server_close()
        application.close()
    if getattr(server, "restart_requested", False):
        if owns_mpl_config:
            os.environ.pop("MPLCONFIGDIR", None)
        _restart(port, token)


def _restart(port, token):
    """Replace this process with a fresh copy of itself, on the same port and token.

    ``exec`` keeps the PID, so a launchd ``KeepAlive`` agent, a terminal or a
    preview runner all keep the same process; the new interpreter imports the
    code now on disk.  Every descriptor but stdin/out/err is closed first, so
    open NWB files are not carried into the new process.
    """
    import resource
    argv = [sys.executable, *(getattr(sys, "orig_argv", None) or [sys.executable, "-m", "electro_gui", *sys.argv[1:]])[1:]]
    env = dict(os.environ, **{RESTART_ENV: json.dumps({"port": port, "token": token})})
    sys.stdout.flush()
    sys.stderr.flush()
    soft = resource.getrlimit(resource.RLIMIT_NOFILE)[0]
    os.closerange(3, soft if 0 < soft < 65536 else 65536)
    os.execve(sys.executable, argv, env)


def _tailscale_addresses():
    """IPv4 addresses from the Tailscale CLI, when it is installed."""
    import shutil
    import subprocess
    for exe in (shutil.which("tailscale"), "/Applications/Tailscale.app/Contents/MacOS/Tailscale"):
        if exe and Path(exe).exists():
            try:
                out = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, timeout=3).stdout.split()
                return [a for a in out if a.count(".") == 3]
            except (OSError, subprocess.SubprocessError):
                return []
    return []


def _lan_addresses():
    """Best-effort addresses of this machine, labelled.

    Tailscale is recognised through its CLI, not by address: campus networks
    (MIT's included) also hand out 100.64.0.0/10 addresses.
    """
    import ipaddress
    import re
    import subprocess
    tailscale = set(_tailscale_addresses())
    found = list(tailscale)
    try:
        text = subprocess.run(["ifconfig"], capture_output=True, text=True, timeout=3).stdout
        found += re.findall(r"inet (\d+\.\d+\.\d+\.\d+)", text)
    except (OSError, subprocess.SubprocessError):
        pass
    out = []
    for address in dict.fromkeys(found):
        ip = ipaddress.ip_address(address)
        if ip.is_loopback or ip.is_link_local:
            continue
        label = "Tailscale" if address in tailscale else "local network" if ip.is_private else "campus / public network"
        out.append(f"{address} ({label})")
    name = socket.gethostname()
    if name:
        out.append(f"{name if '.' in name else name + '.local'} (local network name)")
    return out


def main(argv=None):
    parser = add_arguments(argparse.ArgumentParser(prog="electro-gui", description="Explore any unit in an assembled NWB session, locally."))
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535:
        parser.error("--port must be between 0 and 65535")
    run(args)
