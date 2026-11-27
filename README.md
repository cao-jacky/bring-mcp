# MCP Server for Bring! Shopping

![bring-mcp](./assets/header.jpg)

This project implements a local Model Context Protocol (MCP) server in TypeScript that exposes the functionalities of the Bring! shopping list API. It enables applications like Claude Desktop to interact with your Bring! shopping lists using standardized MCP tools.

The server integrates the `bring-shopping` npm package for Bring! API access and uses the MCP TypeScript SDK v2 server package to provide an MCP-compliant interface.

> **Disclaimer:**  
> This is a personal project. I am not affiliated with Bring! Labs AG in any way.  
> This project uses an **unofficial Bring! API**, which may change or be blocked at any time.  
> This could cause the MCP server to stop functioning without prior notice.

---

## 🧩 Recommended Claude Desktop Configuration

To use this server in Claude Desktop via `npx`, insert the following into your `claude_desktop_config.json` file:

```json
{
  "mcpServers": {
    "bring-mcp": {
      "command": "npx",
      "args": ["-y", "bring-mcp@latest"],
      "env": {
        "BRING_EMAIL": "your_bring_email@example.com",
        "BRING_PASSWORD": "YOUR_BRING_PASSWORD_HERE"
      }
    }
  }
}
```

This is the recommended and most portable configuration. It ensures you always use the latest version published to npm without needing local installation.

> 🔒 **Pinning a version:** `@latest` runs whatever was most recently published, with your Bring! password in its environment. For a more predictable setup, pin an exact version you have reviewed (for example `"bring-mcp@1.1.10"`) and update it deliberately.

---

## 🐳 Docker over HTTP (Hermes Agent, Portainer)

For MCP clients that cannot spawn a local process (for example Hermes Agent running in its own container), the server can also serve MCP over HTTP. The included `Dockerfile` and `docker-compose.yml` set that up. Desktop clients should keep using stdio as shown above.

In HTTP mode the server:

- serves MCP at `http://bring-mcp:3000/mcp`, for both 2025-era clients (stateless Streamable HTTP) and the 2026-07-28 protocol;
- requires `Authorization: Bearer <token>` on every MCP request, and refuses to start without a token of at least 32 characters;
- rejects any request that carries an `Origin` header (browsers always send one; server-side MCP clients do not);
- answers `GET /health` without auth, for the container health check;
- publishes no host port: clients reach it over a shared Docker network.

### Deploy with Portainer

1. Generate a token: `openssl rand -hex 32`.
2. Find the Docker network your Hermes container is on. This is the _Docker_ network name, which is project-prefixed (`hermes_hermes-net`, not `hermes-net`):

   ```bash
   docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' hermes
   ```

3. In Portainer: **Stacks → Add stack → Repository**, point it at this repository (branch `main`, compose path `docker-compose.yml`). Portainer builds the image from the repo; no registry is needed.
4. Set these stack environment variables:

   | Variable                 | Value                                             |
   | ------------------------ | ------------------------------------------------- |
   | `BRING_EMAIL`            | your Bring! login email                           |
   | `BRING_PASSWORD`         | your Bring! password                              |
   | `BRING_MCP_AUTH_TOKEN`   | the token from step 1                             |
   | `AGENT_NETWORK`          | the network from step 2, e.g. `hermes_hermes-net` |
   | `AGENT_NETWORK_EXTERNAL` | `true` (join that network rather than create one) |

5. Deploy. The container should turn healthy within about 10 seconds.

The same works from a shell with a `.env` file (see `.env.example`): `docker compose up -d --build`.

Optionally set `BRING_LOCALE` (see [Item language](#-item-language)).

### Register with Hermes Agent

Add to `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  bring:
    url: 'http://bring-mcp:3000/mcp'
    headers:
      Authorization: 'Bearer ${BRING_MCP_AUTH_TOKEN}'
```

Put `BRING_MCP_AUTH_TOKEN=<the same token>` in `~/.hermes/.env` so it stays out of the config file, then run `/reload-mcp` in a Hermes chat (or restart Hermes). The tools appear prefixed by the server name, for example `mcp_bring_loadLists`.

`[Errno -2] Name or service not known` means the two containers do not share a user-defined network; check `AGENT_NETWORK` and `AGENT_NETWORK_EXTERNAL=true`. A `401` means the token in Hermes does not match `BRING_MCP_AUTH_TOKEN`.

### Running HTTP mode without Docker

```bash
npm run build
MCP_TRANSPORT=http MCP_AUTH_TOKEN=$(openssl rand -hex 32) node build/src/index.js
```

`MCP_HTTP_HOST` defaults to `127.0.0.1` and `MCP_HTTP_PORT` to `3000`.

---

## 🌍 Item language

Bring! stores catalog items under German names (`Milch`, `Äpfel`) and its apps translate them on screen. This server does the same, using Bring!'s own public translation files:

- `getItems` returns names in the configured language (`Milk`, `Apples`). Custom items you typed yourself are returned as typed.
- `saveItem`, `saveItemBatch` and `deleteMultipleItemsFromList` accept names in that language. A name that matches the catalog is stored as the catalog item, so it gets its icon and section in the app and shows correctly for list members using other languages.
- `itemId` in `getItems` results is always the stored key; pass it to `removeItem` and `moveToRecentList`.

Set `BRING_LOCALE` to choose the language. The default is `en-US`. Other examples: `en-GB`, `de-DE`, `fr-FR`. Set it to `none` to get the raw stored names. If the translation file cannot be loaded, names pass through untranslated.

---

## 💬 Using with ChatGPT via OpenAI Secure MCP Tunnel

[OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) lets ChatGPT reach this STDIO server without exposing it through a public endpoint. The tunnel client itself is provided as a downloadable binary, while `bring-mcp` can still be launched through `npx` without a local checkout or installation.

### Prerequisites

- Node.js 22 or newer, including `npm`/`npx`
- ChatGPT developer-mode access
- `Tunnels Read + Use` permissions in the relevant OpenAI Platform organization
- A tunnel ID and runtime API key from [OpenAI Platform tunnel settings](https://platform.openai.com/settings/organization/tunnels)
- The `tunnel-client` binary, available from the download link in the tunnel settings

When creating the tunnel, associate it with the ChatGPT workspace in which you want to use Bring. Otherwise, it will not appear when creating the ChatGPT connection.

### Configure and run the tunnel

Export the tunnel API key and your Bring! credentials in the shell that will run `tunnel-client`:

```bash
export CONTROL_PLANE_API_KEY="sk-..."
export BRING_EMAIL="your_bring_email@example.com"
export BRING_PASSWORD="YOUR_BRING_PASSWORD_HERE"
```

Create a tunnel profile that starts the latest published `bring-mcp` package through `npx`:

```bash
tunnel-client init \
  --sample sample_mcp_stdio_local \
  --profile bring-mcp \
  --tunnel-id tunnel_0123456789abcdef0123456789abcdef \
  --mcp-command "npx -y bring-mcp@latest"
```

Validate the configuration, then start the tunnel:

```bash
tunnel-client doctor --profile bring-mcp --explain
tunnel-client run --profile bring-mcp
```

Keep this process running while using the integration. The environment variables above are inherited by the `npx`-started MCP server.

### Connect the tunnel in ChatGPT

1. In ChatGPT, open **Settings → Security and login** and enable **Developer mode**.
2. Open [ChatGPT Plugins](https://chatgpt.com/plugins) and select the plus button to create a developer-mode app.
3. Enter a name and description, choose **Tunnel** under **Connection**, and select the tunnel created above (or enter its `tunnel_id`).
4. Create the connection and review the 16 discovered Bring! tools.
5. Start a new chat, enable the Bring connection from the tools menu, and try a request such as “Show my Bring shopping lists.”

If ChatGPT cannot discover the server, make sure `tunnel-client run` is still active, rerun the `doctor` command, and verify that the tunnel is associated with the correct ChatGPT workspace. Secure MCP Tunnel is intended for private connections and developer-mode testing; publishing a public ChatGPT plugin requires a stable public HTTPS MCP endpoint.

---

## 🚀 Features

- **Automatic Authentication**: No manual login required - authentication happens automatically on first API call
- Exposes Bring! API functions as MCP tools:
  - 🧾 Load shopping lists
  - 🛒 Get and modify items (add, remove, move)
  - 📦 Batch operations (save multiple items, delete multiple items)
  - 🖼 Save/remove item images
  - 👥 Manage list users
  - 🎯 Get default shopping list UUID
  - 🌐 Load translations & catalog
  - 📨 Retrieve pending invitations
- Communicates via STDIO (for use with Claude Desktop or MCP Inspector)
- Supports MCP protocol revision `2026-07-28` while continuing to serve legacy 2025 clients
- Publishes tool titles, annotations, concrete input/output schemas, and machine-readable structured results
- Marks tool failures with `isError: true` so clients can distinguish them from successful calls
- Supports Bring! credentials via `.env` file or injected environment variables

### Available Tools

- **`loadLists`**: Load all shopping lists from Bring!
- **`getItems`**: Get all items from a specific shopping list
- **`getItemsDetails`**: Get details for items in a list
- **`saveItem`**: Save an item to a shopping list with optional specification
- **`saveItemBatch`**: Save multiple items to a shopping list in one operation
- **`removeItem`**: Remove an item from a specific shopping list
- **`moveToRecentList`**: Move an item to the recently used items list
- **`deleteMultipleItemsFromList`**: Delete multiple items from a list by their names
- **`saveItemImage`**: Save an item image from base64-encoded image data (maximum decoded size: 5 MiB)
- **`removeItemImage`**: Remove an image from an item
- **`getAllUsersFromList`**: Get all users associated with a shopping list
- **`getUserSettings`**: Get settings for the authenticated user
- **`getDefaultList`**: Get the UUID of the default shopping list (use when user doesn't specify a list)
- **`loadTranslations`**: Load translations for the Bring! interface
- **`loadCatalog`**: Load the Bring! item catalog
- **`getPendingInvitations`**: Get pending invitations to join shopping lists

---

## ⚙️ Setup and Installation

1. **Clone the repo (or obtain the files)**

2. **Navigate into the project directory:**

   ```bash
   cd path/to/bring-mcp
   ```

3. **Install dependencies:**

   ```bash
   npm install
   ```

4. **Create `.env` file (if not injecting ENV directly):**

   ```env
   BRING_EMAIL=your_email@example.com
   BRING_PASSWORD=your_password
   ```

5. **Build the project:**

   ```bash
   npm run build
   ```

6. **Make script executable (optional on Unix):**

   ```bash
   chmod +x build/src/index.js
   ```

---

## 🏃 Running the Server

Launch the MCP server with:

```bash
node build/src/index.js
```

If successful, you'll see: `MCP server for Bring! API v<version> is running on STDIO` (on `stderr`).

---

## 🧪 Testing with MCP Inspector

1. Ensure `npm run build` has been executed.
2. Ensure `.env` with valid credentials exists.
3. Run Inspector:

   ```bash
   npx @modelcontextprotocol/inspector node /ABS/PATH/bring-mcp/build/src/index.js
   ```

---

## 🧩 Claude Desktop Integration (Manual Local Setup)

Alternatively, if you prefer a locally built and installed version:

```json
{
  "mcpServers": {
    "mcp-bring": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/bring-mcp/build/src/index.js"],
      "env": {
        "BRING_EMAIL": "your_bring_email@example.com",
        "BRING_PASSWORD": "YOUR_BRING_PASSWORD_HERE"
      }
    }
  }
}
```

---

## 🔧 Development

### Testing

Run tests with:

```bash
npm run test
```

This command runs formatting, linting, and Jest tests with coverage reporting.

For CI testing:

```bash
npm run test:ci
```

### Building

Build the project:

```bash
npm run build
```

### Key Dependencies and Tools

- `@modelcontextprotocol/server`: MCP SDK v2 server and STDIO protocol dispatcher
- `@modelcontextprotocol/client`: Development-only client used for end-to-end protocol compatibility tests
- `@modelcontextprotocol/inspector`: Run on demand with `npx` for testing and debugging MCP servers
- `bring-shopping`: Node.js wrapper for the Bring! API
- `zod`: For schema definition and validation
- `dotenv`: For managing environment variables

---

## ✅ Final Notes

- 🔒 Avoid committing your `.env` file.
- ♻️ `MAIL` and `PW` remain supported as deprecated aliases for existing installations.
- 🧼 Keep credentials out of version control.
- 🛠 MCP Inspector is invaluable for debugging.
- 🔄 Authentication is handled automatically - no manual login required.
- 📦 Use batch operations for efficiency when working with multiple items.

Happy coding with MCP and Bring! 🎉
