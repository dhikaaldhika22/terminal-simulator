# Frontend Terminal Simulator

Frontend ini dibuat sebagai simulator sementara untuk menguji fitur `terminal session` backend sambil menunggu dashboard resmi selesai.

## Stack

- React
- Vite
- Tailwind CSS

## Menjalankan

```bash
cd frontend
npm install
npm run dev
```

Default dev server:

- `http://localhost:5173`

Default backend WebSocket:

- `ws://localhost:8080/ws/terminal`

Kalau mau override URL backend, buat env:

```bash
VITE_TERMINAL_WS_URL=ws://localhost:8080/ws/terminal
```

## Yang Sudah Ada

- form koneksi WebSocket
- open terminal session
- kirim `terminal.command`
- kirim `terminal.prompt_input`
- kirim `terminal.secret_input`
- render realtime `terminal.output`
- handle `terminal.prompt.detected`
- handle `terminal.command.blocked`
- handle `terminal.command.completed`
- handle `terminal.session.failed`
- handle `terminal.session.closed`
