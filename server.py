"""Tiny local server for the Profile Routing Board.

Serves the dashboard over localhost and persists state to dashboard-state.json
in this folder. Uses only the Python standard library.

Close the console window (or press Ctrl+C) to stop it.
"""

import datetime
import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import unicodedata
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATE_FILE = ROOT / "dashboard-state.json"
TMP_FILE = ROOT / "dashboard-state.json.tmp"
STORY_ROOT = Path(r"G:\CONTENTS\4. The Void Theory (^.^)")
OVERRIDES_FILE = ROOT / "story-overrides.json"
OVERRIDES_TMP = ROOT / "story-overrides.json.tmp"
MAX_BODY = 5 * 1024 * 1024
CHROME_EXE = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
LAUNCH_LIMIT = 6
CHROME_PROFILE_RE = re.compile(r"^(?:Default|Profile \d+)$", re.I)
OVERRIDE_LOCK = threading.Lock()
LOG_DIR = ROOT / "logs"
LAUNCH_LOG = LOG_DIR / "launches.jsonl"
LAUNCH_LOG_LOCK = threading.Lock()

STAGE_NAMES = [
    "Brainstorm Title", "Script Written", "Audited Script", "Script Chunks",
    "Voiceover’s Generated", "Lock File Generated", "Video’s Generating",
    "Chunks Rendered", "Video Exported", "Draft thumbnails Generated",
    "Thumbnails Finalized", "Uploaded to YouTube",
]
STORY_RE = re.compile(r"^(\d+)\.\s*(.+)$")
PART_RE = re.compile(r"\b(?:part|chunk)\s*0*(\d+)", re.I)
IGNORE_RE = re.compile(r"instruction|style[-_ ]?lock|research|policy|template", re.I)
AUDIT_RE = re.compile(r"(?<!un)(?:audit(?:ed)?|auted)", re.I)
UNAUDITED_RE = re.compile(r"unaudited", re.I)
SCRIPT_EXTS = {".md", ".txt", ".doc", ".docx", ".rtf"}
AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac"}
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".avi"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"}


def load_overrides():
    if not OVERRIDES_FILE.exists():
        return {}
    try:
        data = json.loads(OVERRIDES_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_overrides(data):
    OVERRIDES_TMP.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    os.replace(OVERRIDES_TMP, OVERRIDES_FILE)


def local_ipv4s():
    found = set()
    try:
        host = socket.gethostname()
        for info in socket.getaddrinfo(host, None, socket.AF_INET):
            ip = info[4][0]
            address = ipaddress.ip_address(ip)
            if address.is_private and not address.is_loopback:
                found.add(ip)
    except Exception:
        pass
    return sorted(found)


def write_launch_log(entry):
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        line = json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n"
        with LAUNCH_LOG_LOCK:
            with LAUNCH_LOG.open("a", encoding="utf-8") as handle:
                handle.write(line)
    except Exception:
        # Logging must never block or break a launch.
        pass


def story_files(folder):
    found = []
    for base, dirs, files in os.walk(str(folder)):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for name in files:
            if name.startswith("."):
                continue
            path = Path(base) / name
            rel = path.relative_to(folder)
            found.append((name, rel, path.suffix.lower()))
    return found


def normalized_words(text):
    text = unicodedata.normalize("NFKD", str(text))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"[^0-9a-z]+", " ", text.lower())
    return text.split()


def title_matches(filename, title):
    name_words = normalized_words(Path(filename).stem)
    title_words = normalized_words(title)
    if not title_words or not name_words:
        return False
    if " ".join(title_words) in " ".join(name_words):
        return True
    hits = sum(1 for word in title_words if word in name_words)
    return hits / len(title_words) >= 0.8


def in_default_folder(rel):
    return any("default" in part.lower() for part in rel.parts[:-1])


def detect_stage(files, title=""):
    counts = {
        "script": 0, "audit": 0, "chunks": 0, "voiceovers": 0,
        "audio": 0, "parts": 0, "renderedParts": 0, "finalVideo": 0, "lockFiles": 0,
        "draftThumbnails": 0, "finalThumbnails": 0,
        "thumbnails": 0, "images": 0,
    }
    chunk_numbers = set()
    zip_numbers = set()
    rendered_part_numbers = set()
    final_videos = 0
    part_videos = 0
    audited_scripts = 0

    for name, rel, ext in files:
        lower = name.lower()
        is_lock = ext in {".md", ".docx"} and in_default_folder(rel) and "lock" in lower

        if ext in IMAGE_EXTS:
            if len(rel.parts) == 1:
                counts["finalThumbnails"] += 1
            elif any(re.search(r"(?:^|[\s._-])thumbnails?$", part.lower()) for part in rel.parts[:-1]):
                counts["draftThumbnails"] += 1
            continue

        if is_lock:
            counts["lockFiles"] += 1

        if ext == ".md" and PART_RE.search(lower):
            for n in PART_RE.findall(lower):
                chunk_numbers.add(int(n))

        if ext == ".zip" and "claude-kurzgesagt" not in lower and PART_RE.search(lower):
            for n in PART_RE.findall(lower):
                zip_numbers.add(int(n))

        if ext in SCRIPT_EXTS and not IGNORE_RE.search(lower) and not is_lock:
            counts["script"] += 1
            if not UNAUDITED_RE.search(lower) and (in_default_folder(rel) or AUDIT_RE.search(lower)):
                audited_scripts += 1

        if ext in AUDIO_EXTS:
            counts["audio"] += 1

        if ext in VIDEO_EXTS:
            if "part" in lower or "chunk" in lower:
                part_videos += 1
                nums = PART_RE.findall(lower)
                if nums:
                    rendered_part_numbers.update(int(n) for n in nums)
                else:
                    rendered_part_numbers.add("file-%d" % part_videos)
            elif title_matches(name, title):
                final_videos += 1

    counts["chunks"] = len(chunk_numbers)
    counts["voiceovers"] = len(zip_numbers)
    counts["parts"] = len(rendered_part_numbers) if rendered_part_numbers else part_videos
    counts["renderedParts"] = counts["parts"]
    counts["finalVideo"] = final_videos
    counts["audit"] = audited_scripts
    counts["thumbnails"] = counts["finalThumbnails"]
    counts["images"] = counts["finalThumbnails"]

    if counts["finalThumbnails"] > 0:
        stage = 11
    elif counts["draftThumbnails"] > 0:
        stage = 10
    elif final_videos > 0:
        stage = 9
    elif part_videos > 0:
        stage = 8
    elif counts["lockFiles"] > 0:
        stage = 6
    elif chunk_numbers and len(zip_numbers) == len(chunk_numbers) and chunk_numbers.issubset(zip_numbers):
        stage = 5
    elif chunk_numbers:
        stage = 4
    elif audited_scripts > 0:
        stage = 3
    elif counts["script"] > 0:
        stage = 2
    else:
        stage = 1
    # Stage 07 has no direct file signal; stage 12 is manual-only.
    return stage, counts


def story_list():
    overrides = load_overrides()
    stories = []
    if not STORY_ROOT.exists():
        return stories
    for entry in STORY_ROOT.iterdir():
        if not entry.is_dir():
            continue
        match = STORY_RE.match(entry.name)
        if not match:
            continue
        number = int(match.group(1))
        if number < 1:
            continue
        sid = str(number)
        title = match.group(2).strip().rstrip("-").strip()
        detected, counts = detect_stage(story_files(entry), title)
        raw_override = overrides.get(sid)
        override = None
        if isinstance(raw_override, dict):
            val = raw_override.get("stage")
            if isinstance(val, int) and 1 <= val <= len(STAGE_NAMES):
                override = val
        stage = override if override else detected
        stories.append({
            "id": sid,
            "number": number,
            "title": title,
            "folder": entry.name,
            "stage": stage,
            "stageName": STAGE_NAMES[stage - 1],
            "detectedStage": detected,
            "overrideStage": override,
            "progress": round((stage - 1) / (len(STAGE_NAMES) - 1) * 100),
            "counts": counts,
            "modified": int(entry.stat().st_mtime * 1000),
        })
    stories.sort(key=lambda s: s["number"], reverse=True)
    return stories


def load_board_state():
    data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("rows"), list):
        raise ValueError("state has no rows")
    return data


def group_launch_plan(data, group_id, limit=LAUNCH_LIMIT, statuses=None, require_part=True):
    profiles = {str(p.get("id")): p for p in data.get("profiles", []) if isinstance(p, dict)}
    row = next((r for r in data.get("rows", []) if isinstance(r, dict) and str(r.get("id")) == str(group_id)), None)
    if not row:
        raise ValueError("group not found")

    targets = []
    skipped = []
    for slot in (row.get("slots") or []):
        if len(targets) >= limit:
            break
        if not isinstance(slot, dict):
            continue
        pid = str(slot.get("profileId") or "")
        if statuses is not None and str(slot.get("status") or "idle") not in statuses:
            continue
        if require_part:
            try:
                part = int(slot.get("part"))
            except (TypeError, ValueError):
                continue
            if part < 1:
                continue
        profile = profiles.get(pid)
        chrome = str((profile or {}).get("chromeProfile") or "").strip()
        if not profile:
            skipped.append(pid or "empty")
        elif not chrome:
            skipped.append(profile.get("name") or pid)
        elif not CHROME_PROFILE_RE.match(chrome):
            skipped.append(chrome)
        else:
            targets.append(chrome)
    return targets, skipped


def launch_chrome_profiles(targets):
    if not CHROME_EXE.exists():
        raise FileNotFoundError("chrome.exe not found")
    for chrome in targets:
        subprocess.Popen(
            [str(CHROME_EXE), "--profile-directory=" + chrome],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
        )


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        # Keep the console readable; only explicit messages are printed below.
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def _send(self, status, payload, content_type="application/json; charset=utf-8"):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/stories":
            return self._send(200, {"root": str(STORY_ROOT), "stories": story_list()})
        if path != "/api/state":
            return super().do_GET()

        if not STATE_FILE.exists():
            return self._send(404, {"error": "no state file yet"})

        try:
            text = STATE_FILE.read_text(encoding="utf-8")
            data = json.loads(text)
            if not isinstance(data, dict):
                raise ValueError("state is not an object")
        except Exception as exc:
            return self._send(500, {"error": "state file unreadable: %s" % exc})

        body = text.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/story-stage":
            return self._post_story_stage()
        if path == "/api/launch-group":
            return self._post_launch_group()
        if path != "/api/state":
            return self._send(404, {"error": "not found"})

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._send(400, {"error": "bad content length"})

        if length <= 0 or length > MAX_BODY:
            return self._send(413, {"error": "body too large"})

        try:
            raw = self.rfile.read(length).decode("utf-8")
            data = json.loads(raw)
        except Exception as exc:
            return self._send(400, {"error": "invalid JSON: %s" % exc})

        if not isinstance(data, dict):
            return self._send(400, {"error": "state must be an object"})
        for key in ("profiles", "rows", "logs"):
            if not isinstance(data.get(key), list):
                return self._send(400, {"error": "missing or invalid '%s'" % key})

        try:
            TMP_FILE.write_text(
                json.dumps(data, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            os.replace(TMP_FILE, STATE_FILE)
        except Exception as exc:
            try:
                if TMP_FILE.exists():
                    TMP_FILE.unlink()
            except OSError:
                pass
            return self._send(500, {"error": "write failed: %s" % exc})

        return self._send(200, {"ok": True, "bytes": STATE_FILE.stat().st_size})

    def _post_story_stage(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._send(400, {"error": "bad content length"})
        if length <= 0 or length > MAX_BODY:
            return self._send(413, {"error": "body too large"})
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as exc:
            return self._send(400, {"error": "invalid JSON: %s" % exc})
        if not isinstance(data, dict):
            return self._send(400, {"error": "body must be an object"})

        sid = str(data.get("id", "")).strip()
        stage = data.get("stage", None)
        if not sid or not sid.isdigit() or int(sid) < 1:
            return self._send(400, {"error": "invalid story id"})
        if stage is not None and (not isinstance(stage, int) or stage < 1 or stage > len(STAGE_NAMES)):
            return self._send(400, {"error": "stage must be 1-%d or null" % len(STAGE_NAMES)})

        try:
            with OVERRIDE_LOCK:
                overrides = load_overrides()
                if stage is None:
                    overrides.pop(sid, None)
                else:
                    overrides[sid] = {"stage": stage, "updated": int(time.time() * 1000)}
                save_overrides(overrides)
        except Exception as exc:
            return self._send(500, {"error": "write failed: %s" % exc})

        return self._send(200, {"ok": True, "id": sid, "stage": stage})

    def _post_launch_group(self):
        client = self.client_address[0] if self.client_address else ""
        if client not in ("127.0.0.1", "::1"):
            return self._send(403, {"error": "launch is local-only"})

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._send(400, {"error": "bad content length"})
        if length <= 0 or length > MAX_BODY:
            return self._send(413, {"error": "body too large"})
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as exc:
            return self._send(400, {"error": "invalid JSON: %s" % exc})
        if not isinstance(data, dict):
            return self._send(400, {"error": "body must be an object"})

        group_id = str(data.get("id", "")).strip()
        if not group_id:
            return self._send(400, {"error": "missing group id"})
        mode = str(data.get("mode", "working")).strip().lower()
        if mode not in ("working", "all"):
            mode = "working"

        write_launch_log({
            "time": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
            "ips": local_ipv4s(),
        })

        try:
            state = load_board_state()
            statuses = ("working",) if mode == "working" else None
            targets, skipped = group_launch_plan(
                state, group_id, statuses=statuses, require_part=(mode == "working"))
            if targets:
                launch_chrome_profiles(targets)
        except Exception as exc:
            return self._send(500, {"error": "launch failed: %s" % exc})

        return self._send(200, {
            "ok": True,
            "id": group_id,
            "mode": mode,
            "launched": targets,
            "skipped": skipped,
            "count": len(targets),
        })


def free_port(start=8765, stop=8776):
    for port in range(start, stop):
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.bind(("127.0.0.1", port))
            return port
        except OSError:
            continue
        finally:
            sock.close()
    return None


def main():
    port = free_port()
    if port is None:
        print("No free port found between 8765 and 8775.")
        return 1

    def lan_addresses():
        found = []
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.connect(("8.8.8.8", 80))
            primary = sock.getsockname()[0]
            sock.close()
            if primary and not primary.startswith("127."):
                found.append(primary)
        except OSError:
            pass
        try:
            for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
                if ip not in found and not ip.startswith("127."):
                    found.append(ip)
        except OSError:
            pass
        return found

    url = "http://127.0.0.1:%d/" % port
    print("Profile Routing Board")
    print("Local: " + url)
    for ip in lan_addresses():
        print("LAN:   http://%s:%d/" % (ip, port))
    print("Phone: use a LAN address above on the same Wi-Fi.")
    print("State: " + str(STATE_FILE))
    print("Warning: LAN access is unauthenticated. Only use a trusted network.")
    print("Close this window (or Ctrl+C) to stop the server.")
    threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        print("Server stopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
