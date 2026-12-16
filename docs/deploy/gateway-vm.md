# A gateway on a virtual machine, in a customer's network

The console hosted somewhere (Stratum Cloud, another data center), the
gateway in the network of the applications that use it. The gateway
**never receives connections from outside**: it calls the console over
HTTPS for its configuration, to report usage, the MCP servers' tools and
people's tokens. Why this shape: [ADR-0029](../adr/0029-gateways-outside-the-consoles-network.md).

What the machine needs:

| | |
|---|---|
| Way out | 443 to the console's name for gateways and to the providers (OpenAI, Anthropic, Google…), directly or through an HTTP proxy |
| Way in | the gateway's port (20128) from the applications' network only; nothing from the internet, no public address |
| Software | Docker (any Linux; the steps use Ubuntu) |

For high availability, two or three of these behind the customer's load
balancer, with a Valkey for shared quotas (`STRATUM_VALKEY_URL`): see the
[Helm README](../../deploy/helm/README.md) for what each setting does.

## The console's side

1. **A name for gateways**, answering only the four routes they call, and
   asking them for a client certificate. With Caddy:

   ```
   sync.example.com {
   	tls {
   		client_auth {
   			mode require_and_verify
   			trust_pool file /etc/caddy/gateways-ca.crt
   		}
   	}
   	@gateways path /api/internal/sync* /api/internal/usage* /api/internal/mcp-catalog* /api/internal/person-token*
   	handle @gateways {
   		reverse_proxy control-plane:3000
   	}
   	respond 404
   }
   ```

   With nginx: `ssl_client_certificate /etc/nginx/gateways-ca.crt;
   ssl_verify_client on;` in that server, and the same four locations.
   The console's own name keeps refusing those routes from outside.

2. **A CA for gateways**, kept where the console's operators keep secrets,
   never on the gateways:

   ```sh
   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
     -subj "/CN=Stratum gateways" -keyout gateways-ca.key -out gateways-ca.crt
   ```

3. **Register the gateway** in the console (Gateways → Register gateway)
   and keep its Instance ID and sync token; the token is shown once.

4. **Its certificate**, 90 days, named after it:

   ```sh
   openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
     -subj "/CN=customer-vm1" -keyout gateway.key -out gateway.csr
   printf 'extendedKeyUsage=clientAuth\n' > ext.cnf
   openssl x509 -req -in gateway.csr -CA gateways-ca.crt -CAkey gateways-ca.key \
     -days 90 -extfile ext.cnf -out gateway.crt
   ```

   Better: the key made on the machine and only the request (`.csr`)
   sent to be signed, so the key never leaves it.

## The machine's side

```sh
sudo apt-get update && sudo apt-get install -y docker.io
sudo systemctl enable --now docker

sudo install -d -m 700 /etc/stratum
sudo install -m 600 gateway.crt gateway.key /etc/stratum/
sudo chown 65532:65532 /etc/stratum/gateway.crt /etc/stratum/gateway.key   # the image's user

sudo tee /etc/stratum/gateway.env >/dev/null <<EOF
STRATUM_CP_URL=https://sync.example.com
STRATUM_INSTANCE_ID=<instance id>
STRATUM_SYNC_TOKEN=<sync token>
STRATUM_SNAPSHOT_KEY=$(openssl rand -hex 32)
STRATUM_CP_CLIENT_CERT=/etc/stratum/gateway.crt
STRATUM_CP_CLIENT_KEY=/etc/stratum/gateway.key
EOF
sudo chmod 600 /etc/stratum/gateway.env
```

With an HTTP proxy for the way out, add `HTTPS_PROXY=http://proxy:3128`
and `NO_PROXY=localhost,127.0.0.1,<the applications' network>`. A proxy
that inspects TLS must leave the console's name out: it would replace the
gateway's certificate with its own.

```sh
sudo docker run -d --name stratum-gateway --restart unless-stopped \
  --env-file /etc/stratum/gateway.env \
  -v /etc/stratum/gateway.crt:/etc/stratum/gateway.crt:ro \
  -v /etc/stratum/gateway.key:/etc/stratum/gateway.key:ro \
  -v stratum-gateway:/var/lib/stratum \
  -p 20128:20128 -p 127.0.0.1:9090:9090 \
  --read-only --tmpfs /tmp \
  ghcr.io/getstratum/stratum-gateway:<version>
```

The same version as the console; client certificates need 1.4 or later.
`STRATUM_SNAPSHOT_KEY` encrypts the copy of the configuration on disk
(provider keys included), so the gateway starts and serves while the
console is unreachable.

Then:

```sh
curl -s localhost:20128/readyz                 # ready: configuration loaded
sudo docker logs stratum-gateway | grep -i "control plane"
sudo ufw allow from <applications' network> to any port 20128 proto tcp && sudo ufw enable
```

In the console, Gateways shows its last sync and version. Applications
call `http://<machine>:20128/v1` with their Stratum keys; for TLS on that
side too, put the customer's reverse proxy in front and list it in
`STRATUM_TRUSTED_PROXIES`, so Requests records the clients' addresses.

## Renewing the certificate

Issue a new one before it expires and copy it over the old files: the
gateway reads them again within 30 seconds, without a restart (bind-mount
the directory instead of the files if your tool replaces files rather than
writing into them). It warns in its log from 14 days before, and
`stratum_cp_client_cert_expiry_timestamp_seconds` on port 9090 is the date
to alert on.

## Taking a gateway out

Deregister it in Gateways: its token stops working at once. Its certificate
lasts until it expires; to cut it at once too, have the proxy trust single
certificates instead of the CA (Caddy's `trusted_leaf_cert_file`, one per
gateway) and remove its line.
