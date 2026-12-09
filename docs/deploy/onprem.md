# Stratum on premise

Kubernetes you run (kubeadm, RKE2, k3s, Rancher, Tanzu...), with
`values-prod.yaml` and `platforms/onprem.yaml`.

## What the cluster needs

| | Suggested | Why |
|---|---|---|
| Nodes | 3 or more, in 3 failure domains (racks, hosts) labelled `topology.kubernetes.io/zone` | the gateways spread across them |
| Load balancer | MetalLB, or your hardware in front of the nodes | the Gateway's (or ingress-nginx's) Service |
| Way in | a Gateway API implementation (Envoy Gateway, NGINX Gateway Fabric, Cilium), or ingress-nginx | the console and the API, 15-minute reads for streams |
| Certificates | cert-manager with your CA or ACME | `expose.tls.clusterIssuer` |
| Volumes | a replicated StorageClass (Ceph RBD, Longhorn, your SAN's CSI) | PostgreSQL and Valkey |
| PostgreSQL | the CloudNativePG operator | 3 instances, automatic failover |
| Object storage | MinIO or Ceph RGW (S3) | the database's backups and WAL |
| Network policies | Calico or Cilium | the NetworkPolicies are enforced |
| Secrets | External Secrets Operator with Vault | `externalSecrets` |

Without zone labels, set `gateway.topologySpread.zoneWhenUnsatisfiable:
ScheduleAnyway`: otherwise the gateways stay Pending.

## Install

```sh
kubectl create namespace stratum
kubectl label namespace stratum pod-security.kubernetes.io/enforce=restricted
# The database's user, and the bucket's keys for its backups
kubectl -n stratum create secret generic stratum-postgresql --type=kubernetes.io/basic-auth \
  --from-literal=username=stratum --from-literal=password="$(openssl rand -hex 24)"
kubectl -n stratum create secret generic stratum-cnpg-backup \
  --from-literal=ACCESS_KEY_ID=... --from-literal=ACCESS_SECRET_KEY=...
kubectl -n stratum create secret generic stratum-valkey --from-literal=default="$(openssl rand -hex 24)"
# stratum-control-plane and stratum-gateway: see deploy/helm/stratum/README.md (Production)

helm install stratum oci://ghcr.io/getstratum/charts/stratum -n stratum \
  -f values-prod.yaml -f platforms/onprem.yaml \
  --set global.domain=stratum.example.com \
  --set expose.tls.clusterIssuer=internal-ca \
  --set cnpg.backups.endpointURL=https://minio.example.com
```

`DATABASE_URL` in `stratum-control-plane`:
`postgresql://stratum:<password>@stratum-cnpg-rw:5432/stratum`.

Every `helm upgrade` takes the same `-f` files as the install, never
`--reuse-values` (it can leave out what a new chart version adds).
An upgrade without `platforms/onprem.yaml` would leave the CloudNativePG
cluster out of the release: the chart refuses it, and the cluster keeps
`helm.sh/resource-policy: keep`, so neither that nor `helm uninstall`
deletes the database. Delete it by hand (`kubectl delete
clusters.postgresql.cnpg.io stratum-cnpg`) once its data is elsewhere.

## Gateway API instead of ingress-nginx

ingress-nginx is no longer maintained (March 2026). New installations
should come in through Gateway API: add `-f platforms/onprem-gateway-api.yaml`
after `platforms/onprem.yaml`, and make the Gateway the HTTPRoutes attach
to. With cert-manager (its Gateway API support turned on), one listener per
host, each with its certificate:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: stratum
  namespace: gateway-system
  annotations:
    cert-manager.io/cluster-issuer: internal-ca
spec:
  gatewayClassName: eg          # your implementation's GatewayClass
  listeners:
    - name: consola
      hostname: consola.stratum.example.com
      protocol: HTTPS
      port: 443
      tls: { mode: Terminate, certificateRefs: [{ name: stratum-consola-tls }] }
      allowedRoutes:
        namespaces:
          from: Selector
          selector: { matchLabels: { kubernetes.io/metadata.name: stratum } }
    - name: gateway
      hostname: gateway.stratum.example.com
      protocol: HTTPS
      port: 443
      tls: { mode: Terminate, certificateRefs: [{ name: stratum-gateway-tls }] }
      allowedRoutes:
        namespaces:
          from: Selector
          selector: { matchLabels: { kubernetes.io/metadata.name: stratum } }
```

- The HTTPRoutes ask for 15 minutes per request (`timeouts.request`), for
  long streamed answers. Check that your implementation honours it, and
  that its own idle timeouts and body limit (30 MB: images and audio) are
  as long: Envoy Gateway sets them in its ClientTrafficPolicy and
  BackendTrafficPolicy.
- `networkPolicy.ingressFrom` names where the Gateway's proxies run:
  `envoy-gateway-system` in the file; the Gateway's namespace for NGINX
  Gateway Fabric and Istio.
- `gateway.gateway.trustedProxies`: the proxies' addresses (the pod network), so
  Requests show the client's address.

To move an installation from ingress-nginx: make the Gateway with its
certificates first, upgrade with the new file (the Ingresses become
HTTPRoutes), point DNS at the Gateway's address, then remove ingress-nginx.

## Check

```sh
kubectl -n stratum get pods -o wide        # gateways on different nodes
kubectl -n stratum get clusters.postgresql.cnpg.io
helm test stratum -n stratum               # NetworkPolicies enforced
```

Practise the failures before relying on them: drain a node with a gateway
and a database instance (`kubectl drain`), and restore the database into a
new cluster from the bucket (CloudNativePG's `bootstrap.recovery`).
