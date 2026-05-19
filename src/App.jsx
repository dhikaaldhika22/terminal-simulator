import { useEffect, useMemo, useRef, useState } from "react";

const MAX_EVENTS = 100;
const MAX_OUTPUT_LINES = 300;
const SENTINEL_PATTERN = /__SENTUH_TERM_DONE__[^_]*__\d+__/g;
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CARRIAGE_RETURN_PATTERN = /\r(?!\n)/g;

const QUICK_ACTIONS = [
  { label: "Apt Install", value: "sudo apt install neofetch\n" },
  { label: "Apt Update", value: "sudo apt update\n" },
  { label: "Disk Usage", value: "df -h\n" },
  { label: "Hostname", value: "hostname\n" },
];

function getDefaultWsUrl() {
  const envValue = import.meta.env.VITE_TERMINAL_WS_URL;
  if (envValue) {
    return envValue;
  }

  if (typeof window === "undefined") {
    return "ws://localhost:8080/ws/terminal";
  }

  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//localhost:8080/ws/terminal`;
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function safeJsonParse(input) {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

function cleanTerminalText(input) {
  if (!input) {
    return "";
  }

  return input
    .replace(SENTINEL_PATTERN, "")
    .replace(ANSI_PATTERN, "")
    .replace(CARRIAGE_RETURN_PATTERN, "")
    .replace(/\u0007/g, "");
}

function inferPromptKindFromOutput(text) {
  const normalized = text.toLowerCase();

  if (normalized.includes("[sudo] password for") || normalized.includes("password:")) {
    return "sudo_password";
  }

  if (
    normalized.includes("do you want to continue? [y/n]") ||
    normalized.includes("ok to proceed? (y)") ||
    normalized.includes("continue? [y/n]") ||
    normalized.includes("continue? [y/n]".toLowerCase())
  ) {
    return "confirmation";
  }

  return "";
}

function inferSessionMethodFromOpenStatus(status) {
  const normalized = String(status || "").toLowerCase();
  // In backend script_run mode, session is opened as active immediately.
  if (normalized === "active") {
    return "script_run";
  }
  return "interactive";
}

function inferSessionMethodFromBlockReason(reason) {
  const normalized = String(reason || "").toLowerCase();
  if (normalized.includes("script_run")) {
    return "script_run";
  }
  return "";
}

function App() {
  const socketRef = useRef(null);
  const outputEndRef = useRef(null);
  const inputRef = useRef(null);
  const [wsUrl, setWsUrl] = useState(getDefaultWsUrl());
  const [token, setToken] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [shell, setShell] = useState("bash");
  const [cols, setCols] = useState(120);
  const [rows, setRows] = useState(32);
  const [sessionId, setSessionId] = useState("");
  const [connectionState, setConnectionState] = useState("disconnected");
  const [sessionState, setSessionState] = useState("idle");
  const [sessionMethod, setSessionMethod] = useState("unknown");
  const [inputMode, setInputMode] = useState("command");
  const [promptKind, setPromptKind] = useState("");
  const [inputValue, setInputValue] = useState("");
  const [commandHistory, setCommandHistory] = useState([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [events, setEvents] = useState([]);
  const [outputLines, setOutputLines] = useState([
    {
      id: crypto.randomUUID(),
      stream: "system",
      text: "Simulator ready. Connect WebSocket, open session, lalu kirim command.",
    },
  ]);

  const isConnected = connectionState === "connected";
  const canOpenSession = isConnected && !sessionId && deviceId.trim() !== "";
  const canSendInput = isConnected && sessionId !== "";

  const terminalHeaderText = useMemo(() => {
    if (!sessionId) {
      return "No active session";
    }
    if (inputMode === "secret") {
      return `Awaiting secret input: ${promptKind || "password"}`;
    }
    if (inputMode === "prompt") {
      return `Awaiting prompt input: ${promptKind || "confirmation"}`;
    }
    return `Session ${sessionId}`;
  }, [inputMode, promptKind, sessionId]);

  const sessionMethodText = useMemo(() => {
    if (!sessionId) {
      return "unknown";
    }
    return sessionMethod;
  }, [sessionId, sessionMethod]);

  useEffect(() => {
    outputEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [outputLines]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [inputMode, sessionId, connectionState]);

  useEffect(() => {
    return () => {
      if (socketRef.current) {
        socketRef.current.close();
      }
    };
  }, []);

  function appendEvent(direction, event, data) {
    setEvents((prev) => {
      const next = [
        {
          id: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          direction,
          event,
          data,
        },
        ...prev,
      ];
      return next.slice(0, MAX_EVENTS);
    });
  }

  function appendOutput(stream, text) {
    const cleaned = cleanTerminalText(text);
    if (!cleaned) {
      return;
    }
    setOutputLines((prev) => {
      const next = [
        ...prev,
        {
          id: crypto.randomUUID(),
          stream,
          text: cleaned,
        },
      ];
      return next.slice(-MAX_OUTPUT_LINES);
    });
  }

  function connectSocket() {
    if (!wsUrl.trim() || !token.trim()) {
      appendOutput("system", "WS URL dan token wajib diisi sebelum connect.");
      return;
    }

    if (socketRef.current) {
      socketRef.current.close();
      socketRef.current = null;
    }

    setConnectionState("connecting");
    const url = new URL(wsUrl.trim());
    url.searchParams.set("token", token.trim());

    const socket = new WebSocket(url.toString());
    socketRef.current = socket;

    socket.onopen = () => {
      setConnectionState("connected");
      appendOutput("system", "WebSocket connected.");
    };

    socket.onclose = () => {
      setConnectionState("disconnected");
      setSessionState("idle");
      setSessionMethod("unknown");
      setSessionId("");
      setPromptKind("");
      setInputMode("command");
      appendOutput("system", "WebSocket disconnected.");
    };

    socket.onerror = () => {
      appendOutput("stderr", "WebSocket error. Check backend URL, token, dan service status.");
    };

    socket.onmessage = (message) => {
      const parsed = safeJsonParse(message.data);
      if (!parsed) {
        appendOutput("stderr", `Invalid JSON from backend: ${message.data}`);
        return;
      }

      appendEvent("in", parsed.event, parsed.data);
      handleIncomingEvent(parsed.event, parsed.data);
    };
  }

  function disconnectSocket() {
    if (socketRef.current) {
      socketRef.current.close();
      socketRef.current = null;
    }
  }

  function sendEvent(event, data) {
    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
      appendOutput("stderr", "WebSocket belum connected.");
      return false;
    }

    const payload = { event, data };
    socketRef.current.send(JSON.stringify(payload));
    appendEvent("out", event, data);
    return true;
  }

  function handleIncomingEvent(event, data) {
    switch (event) {
      case "terminal.session.opened":
        setSessionId(data?.session_id || "");
        setSessionState(data?.status || "opening");
        setSessionMethod(inferSessionMethodFromOpenStatus(data?.status));
        appendOutput("system", `Session opened: ${data?.session_id || "-"}`);
        break;
      case "terminal.output":
        setSessionState((prev) => (prev === "opening" || prev === "idle" ? "active" : prev));
        appendOutput(data?.stream || "stdout", data?.data || "");
        if (inputMode === "command" && sessionMethod !== "script_run") {
          const inferredPrompt = inferPromptKindFromOutput(data?.data || "");
          if (inferredPrompt === "sudo_password") {
            setPromptKind("sudo_password");
            setInputMode("secret");
          } else if (inferredPrompt === "confirmation") {
            setPromptKind("confirmation");
            setInputMode("prompt");
          }
        }
        break;
      case "terminal.prompt.detected":
        setSessionMethod("interactive");
        setPromptKind(data?.prompt_kind || "");
        if (data?.prompt_kind === "sudo_password" || data?.prompt_kind === "password") {
          setInputMode("secret");
          appendOutput("system", `Prompt detected: ${data?.prompt_kind}. Input switched to secret mode.`);
        } else {
          setInputMode("prompt");
          appendOutput("system", `Prompt detected: ${data?.prompt_kind || "confirmation"}.`);
        }
        break;
      case "terminal.command.completed":
        setInputMode("command");
        setPromptKind("");
        setSessionState("active");
        appendOutput("system", `Command completed. Exit code: ${data?.exit_code ?? "-"}. Duration: ${data?.duration_ms ?? 0} ms.`);
        break;
      case "terminal.command.blocked":
        {
          const inferredMethod = inferSessionMethodFromBlockReason(data?.reason);
          if (inferredMethod) {
            setSessionMethod(inferredMethod);
            setInputMode("command");
            setPromptKind("");
          }
        }
        appendOutput("stderr", `Command blocked: ${data?.reason || "blocked by policy"}`);
        break;
      case "terminal.session.failed":
        setSessionState("failed");
        setSessionMethod("unknown");
        setInputMode("command");
        setPromptKind("");
        setInputValue("");
        appendOutput("stderr", `Session failed: ${data?.reason || "unknown error"}`);
        break;
      case "terminal.session.closed":
        setSessionState("closed");
        setSessionMethod("unknown");
        setInputMode("command");
        setPromptKind("");
        setSessionId("");
        setInputValue("");
        appendOutput("system", `Session closed: ${data?.reason || "closed"}`);
        break;
      default:
        setSessionState((prev) => (prev === "idle" ? "active" : prev));
        break;
    }
  }

  function openSession() {
    const ok = sendEvent("terminal.session.open", {
      device_id: deviceId.trim(),
      shell,
      cols: Number(cols),
      rows: Number(rows),
    });
    if (ok) {
      setSessionState("opening");
      setSessionMethod("unknown");
      appendOutput("system", `Opening session for device ${deviceId.trim()}...`);
    }
  }

  function closeSession() {
    if (!sessionId) {
      return;
    }
    sendEvent("terminal.session.close", {
      session_id: sessionId,
      reason: "closed by simulator operator",
    });
  }

  function submitInput(event) {
    event.preventDefault();
    const trimmedValue = inputValue.trimEnd();
    if (!trimmedValue) {
      return;
    }
    if (!sessionId) {
      appendOutput("stderr", "No active session.");
      return;
    }

    let eventName = "terminal.command";
    if (inputMode === "secret") {
      eventName = "terminal.secret_input";
    } else if (inputMode === "prompt") {
      eventName = "terminal.prompt_input";
    }

    const payload = {
      session_id: sessionId,
      device_id: deviceId.trim(),
      data: inputValue.endsWith("\n") ? inputValue : `${inputValue}\n`,
    };

    if (eventName === "terminal.secret_input") {
      payload.secret_kind = promptKind || "password";
    }

    if (sendEvent(eventName, payload)) {
      if (eventName === "terminal.command") {
        appendOutput("stdin", `$ ${trimmedValue}`);
        setCommandHistory((prev) => {
          const next = [...prev, trimmedValue];
          return next.slice(-50);
        });
        setHistoryIndex(-1);
      } else if (eventName === "terminal.prompt_input") {
        appendOutput("stdin", trimmedValue);
      } else {
        appendOutput("system", "Secret input sent.");
      }
      setInputValue("");
    }
  }

  function handleInputKeyDown(event) {
    if (inputMode !== "command" || commandHistory.length === 0) {
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      setHistoryIndex((prev) => {
        const nextIndex = prev === -1 ? commandHistory.length - 1 : Math.max(prev - 1, 0);
        setInputValue(commandHistory[nextIndex] || "");
        return nextIndex;
      });
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHistoryIndex((prev) => {
        if (prev === -1) {
          return -1;
        }

        const nextIndex = prev + 1;
        if (nextIndex >= commandHistory.length) {
          setInputValue("");
          return -1;
        }

        setInputValue(commandHistory[nextIndex] || "");
        return nextIndex;
      });
    }
  }

  function resetTranscript() {
    setOutputLines([
      {
        id: crypto.randomUUID(),
        stream: "system",
        text: "Transcript reset.",
      },
    ]);
    setEvents([]);
  }

  return (
    <div className="min-h-screen bg-grid bg-[size:32px_32px] px-4 py-6 text-ink sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <div className="overflow-hidden rounded-[2rem] border border-white/70 bg-white/80 shadow-panel backdrop-blur">
          <div className="relative overflow-hidden px-6 py-8 sm:px-8">
            <div className="absolute inset-0 bg-gradient-to-r from-signal/10 via-transparent to-surge/10" />
            <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="max-w-3xl">
                <div className="mb-3 inline-flex items-center rounded-full border border-signal/20 bg-signal/5 px-3 py-1 text-xs font-semibold uppercase tracking-[0.22em] text-signal">
                  Terminal Session Simulator
                </div>
                <h1 className="font-serif text-4xl font-semibold tracking-tight text-ink sm:text-5xl">
                  React + Tailwind playground untuk membuktikan terminal session backend bekerja.
                </h1>
                <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-600 sm:text-base">
                  Simulator ini dipakai sambil menunggu dashboard resmi. Alurnya langsung konek ke WebSocket backend, buka session, kirim command, tangkap prompt, dan render output realtime.
                </p>
              </div>
              <div className="grid gap-3 rounded-3xl border border-slate-200 bg-slate-950 p-5 text-slate-100 sm:min-w-[320px]">
                <StatusRow label="Connection" value={connectionState} tone={connectionState === "connected" ? "emerald" : connectionState === "connecting" ? "amber" : "slate"} />
                <StatusRow label="Session" value={sessionState} tone={sessionState === "active" ? "emerald" : sessionState === "opening" ? "amber" : sessionState === "failed" ? "rose" : "slate"} />
                <StatusRow label="Method" value={sessionMethodText} tone={sessionMethod === "script_run" ? "amber" : sessionMethod === "interactive" ? "cyan" : "slate"} />
                <StatusRow label="Mode" value={inputMode} tone={inputMode === "secret" ? "rose" : inputMode === "prompt" ? "amber" : "cyan"} />
                <div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-3 text-xs text-slate-300">
                  <div className="font-semibold text-slate-100">{terminalHeaderText}</div>
                  <div className="mt-1 break-all">Device: {deviceId || "-"}</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="grid gap-6 xl:grid-cols-[360px_minmax(0,1fr)_360px]">
          <section className="rounded-[1.75rem] border border-white/70 bg-white/85 p-5 shadow-panel backdrop-blur">
            <PanelTitle eyebrow="Transport" title="Connection Setup" />
            <div className="mt-5 space-y-4">
              <Field label="WebSocket URL">
                <input className={inputClassName()} value={wsUrl} onChange={(e) => setWsUrl(e.target.value)} placeholder="ws://localhost:8080/ws/terminal" />
              </Field>
              <Field label="Access Token">
                <textarea className={`${inputClassName()} min-h-28 resize-y`} value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste JWT token di sini" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Device ID">
                  <input className={inputClassName()} value={deviceId} onChange={(e) => setDeviceId(e.target.value)} placeholder="UUID device" />
                </Field>
                <Field label="Shell">
                  <select className={inputClassName()} value={shell} onChange={(e) => setShell(e.target.value)}>
                    <option value="bash">bash</option>
                    <option value="sh">sh</option>
                    <option value="zsh">zsh</option>
                    <option value="powershell">powershell</option>
                    <option value="cmd">cmd</option>
                  </select>
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Cols">
                  <input className={inputClassName()} type="number" value={cols} onChange={(e) => setCols(e.target.value)} />
                </Field>
                <Field label="Rows">
                  <input className={inputClassName()} type="number" value={rows} onChange={(e) => setRows(e.target.value)} />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <button className={primaryButtonClassName()} onClick={connectSocket} disabled={isConnected || connectionState === "connecting"}>
                  {connectionState === "connecting" ? "Connecting..." : "Connect WS"}
                </button>
                <button className={secondaryButtonClassName()} onClick={disconnectSocket} disabled={!isConnected}>
                  Disconnect
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <button className={primaryButtonClassName("from-surge to-teal-500")} onClick={openSession} disabled={!canOpenSession}>
                  Open Session
                </button>
                <button className={secondaryButtonClassName()} onClick={closeSession} disabled={!sessionId}>
                  Close Session
                </button>
              </div>
            </div>
          </section>

          <section className="rounded-[1.75rem] border border-slate-900/80 bg-slate-950 text-slate-100 shadow-panel">
            <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
              <div>
                <div className="text-xs uppercase tracking-[0.22em] text-surge/80">Live Terminal</div>
                <div className="mt-1 text-sm text-slate-300">{terminalHeaderText}</div>
              </div>
              <button className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300 transition hover:border-white/20 hover:text-white" onClick={resetTranscript}>
                Reset Transcript
              </button>
            </div>

            <div className="h-[480px] overflow-y-auto px-5 py-5 font-mono text-sm leading-7">
              {outputLines.map((line) => (
                <div key={line.id} className={outputLineClassName(line.stream)}>
                  <span>{line.text}</span>
                </div>
              ))}
              <div ref={outputEndRef} />
            </div>

            <div className="border-t border-white/10 px-5 py-4">
              <div className="mb-3 flex flex-wrap gap-2">
                {QUICK_ACTIONS.map((action) => (
                  <button
                    key={action.label}
                    className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300 transition hover:border-surge/60 hover:text-white"
                    onClick={() => setInputValue(action.value)}
                    type="button"
                  >
                    {action.label}
                  </button>
                ))}
              </div>

              <form className="flex flex-col gap-3 sm:flex-row" onSubmit={submitInput}>
                <input
                  ref={inputRef}
                  className={`min-w-0 flex-1 rounded-2xl border px-4 py-3 text-sm outline-none transition ${inputMode === "secret"
                    ? "border-rose-500/30 bg-rose-500/10 text-white placeholder:text-rose-200/60 focus:border-rose-400"
                    : inputMode === "prompt"
                      ? "border-amber-500/30 bg-amber-500/10 text-white placeholder:text-amber-200/60 focus:border-amber-400"
                      : "border-white/10 bg-white/5 text-white placeholder:text-slate-500 focus:border-surge/50"}`}
                  type={inputMode === "secret" ? "password" : "text"}
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  onKeyDown={handleInputKeyDown}
                  placeholder={getInputPlaceholder(inputMode, promptKind)}
                  disabled={!canSendInput}
                  autoComplete="off"
                  spellCheck="false"
                />
                <button className={primaryButtonClassName("from-signal to-surge")} disabled={!canSendInput} type="submit">
                  Send
                </button>
              </form>
              <div className="mt-3 text-xs text-slate-400">
                Prompt mode hanya dipakai untuk method interactive. Jika method script_run, semua input akan diperlakukan sebagai command one-shot.
              </div>
            </div>
          </section>

          <section className="rounded-[1.75rem] border border-white/70 bg-white/85 p-5 shadow-panel backdrop-blur">
            <PanelTitle eyebrow="Timeline" title="Event Stream" />
            <div className="mt-5 space-y-3">
              {events.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-slate-200 bg-slate-50 px-4 py-10 text-center text-sm text-slate-500">
                  Belum ada event. Mulai dengan connect lalu open session.
                </div>
              ) : (
                events.map((item) => (
                  <article key={item.id} className="rounded-3xl border border-slate-200 bg-slate-50 px-4 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] ${item.direction === "out" ? "bg-signal/10 text-signal" : "bg-surge/10 text-teal-700"}`}>
                        {item.direction}
                      </span>
                      <span className="text-xs text-slate-500">{formatTime(item.timestamp)}</span>
                    </div>
                    <div className="mt-3 text-sm font-semibold text-ink">{item.event}</div>
                    <pre className="mt-3 overflow-x-auto rounded-2xl bg-slate-950 px-3 py-3 text-xs text-slate-100">
                      {JSON.stringify(item.data, null, 2)}
                    </pre>
                  </article>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <label className="block">
      <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">{label}</div>
      {children}
    </label>
  );
}

function PanelTitle({ eyebrow, title }) {
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">{eyebrow}</div>
      <h2 className="mt-2 text-xl font-semibold tracking-tight text-ink">{title}</h2>
    </div>
  );
}

function StatusRow({ label, value, tone }) {
  const toneClass =
    tone === "emerald"
      ? "bg-emerald-400/15 text-emerald-200"
      : tone === "amber"
        ? "bg-amber-400/15 text-amber-200"
        : tone === "rose"
          ? "bg-rose-400/15 text-rose-200"
          : tone === "cyan"
            ? "bg-cyan-400/15 text-cyan-200"
            : "bg-white/10 text-slate-300";

  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/5 px-3 py-3">
      <span className="text-xs uppercase tracking-[0.18em] text-slate-400">{label}</span>
      <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] ${toneClass}`}>
        {value}
      </span>
    </div>
  );
}

function inputClassName() {
  return "w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-ink outline-none transition placeholder:text-slate-400 focus:border-signal focus:ring-4 focus:ring-signal/10";
}

function primaryButtonClassName(gradient = "from-signal to-indigo-500") {
  return `rounded-2xl bg-gradient-to-r ${gradient} px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-signal/20 transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-50`;
}

function secondaryButtonClassName() {
  return "rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
}

function outputLineClassName(stream) {
  switch (stream) {
    case "stderr":
      return "whitespace-pre-wrap break-words text-rose-300";
    case "stdin":
      return "whitespace-pre-wrap break-words text-cyan-300";
    case "system":
      return "whitespace-pre-wrap break-words text-amber-300";
    default:
      return "whitespace-pre-wrap break-words text-slate-100";
  }
}

function getInputPlaceholder(mode, promptKind) {
  if (mode === "secret") {
    return `Enter ${promptKind || "password"}...`;
  }
  if (mode === "prompt") {
    return "Enter prompt response, e.g. y";
  }
  return "Type command here, e.g. sudo apt install neofetch";
}

export default App;
