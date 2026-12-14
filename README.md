# Silly Ideas

A private notebook for project ideas: Markdown notes you edit as formatted text, Excalidraw drawings,
`[[links]]` between them, and a Claude window that can read and write it all.

## Set up

Needs Node 20.19+, Docker, and a C++ compiler (for `node-pty`).

```sh
npm install
cp .env.example .env      # skip if .env exists; set ORIGIN and the two passwords
docker compose up -d      # MySQL
npm run build:claude      # the container the Claude window runs in
npm run build
npm start
```

The first start prints a **setup code**. Open the site, enter it, and save the passkey in your password
manager. After that only your passkeys get in. Add a second one under Settings as a backup.

The first time you open the Claude window, sign in with your Claude subscription. It remembers you.

### On your own domain

Passkeys only work over HTTPS (or on `localhost`) and are tied to the hostname, so decide on the address
*before* creating your passkey. Set `ORIGIN=https://ideas.example.com` in `.env` and add to your Caddyfile:

```
ideas.example.com {
	reverse_proxy 127.0.0.1:3210
}
```

If the proxy runs on another machine, set `HOST` to this machine's private address (such as a WireGuard one)
and point the proxy there instead. With Traefik, that is a file in its dynamic configuration directory:

```yaml
http:
  routers:
    silly-ideas:
      rule: Host(`ideas.example.com`)
      entryPoints: [websecure]
      service: silly-ideas
      tls:
        certResolver: letsencrypt
  services:
    silly-ideas:
      loadBalancer:
        servers:
          - url: http://10.0.0.2:3210
```

`websecure` and `letsencrypt` must match the names in your own Traefik configuration.

### Keep it running

`npm start` ends with your terminal. To start the app at boot and restart it if it crashes, check the user and
paths in `deploy/silly-ideas.service`, then:

```sh
sudo cp deploy/silly-ideas.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now silly-ideas
journalctl -u silly-ideas -n 20      # logs, and the setup code on first start
```

After changing the code or `.env`: `npm run deploy`. It makes sure MySQL is running, builds the site and restarts the
app. If a step fails it stops there, and the app is not restarted.

MySQL and the Claude window stay in Docker. The app doesn't, because it starts the Claude containers: inside
Docker it would need the Docker socket, which gives full control of the machine.

## Everyday commands

| | |
| --- | --- |
| `npm run deploy` | Put changes live: the only restart command you need |
| `npm test` | Server tests, on a throwaway database |
| `npm run dev:server` and `npm run dev` | Development, at http://localhost:5173 |
| `npm run build:claude` | Also how you update Claude Code |
| `npm run reset-passkeys` | If you lose your passkeys. Then restart for a new setup code |

Back up the database:

```sh
docker compose exec -T mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction "$MYSQL_DATABASE"' > backup.sql
```

## Reading

A project opens at its **main note**. The first note you create becomes it; pick another with "Make main note"
in the file list's menu. Notes open for reading, with the path from the main note above and the linked notes and
headings beside it. Press Ctrl+E to edit. A link to a drawing shows the drawing itself. The map shows the whole
web of notes, including the ones nothing leads to yet. "Brainstorm" on the front page is a Claude that isn't
tied to a project and can turn an idea you like into a new one.

## History

Every note and drawing keeps its old versions. Open them with the clock button above the document, where you
can compare, name and restore them. Your own edits are grouped into one version per 10 minutes; every edit by
an AI is its own version. Restoring adds a version on top, so it can be undone too. Versions are compressed
and stored in MySQL, so the database backup includes them. Deleting a document deletes its history.

## Using it from other AI tools (MCP)

Create a token under Settings; it shows the command for connecting Claude Code. The endpoint is `/mcp`.
Tokens are read-only unless you allow writing. Then the AI can write notes, draw and change diagrams, and
restore old versions. No tool can delete a note, drawing or project.

## The Claude window

It's the real Claude Code console, on your subscription. It can read the notebook and add notes freely, and asks
before changing an existing note or searching the web. Typing `!command` in Claude Code opens a shell, so it runs
in a container that can only reach its own home folder (`data/claude-home`), the notebook and the network.
A conversation keeps running for 30 minutes after you close the page.
