# Stratum on Amazon EKS

With `values-prod.yaml` and `platforms/eks.yaml`.

## AWS pieces

| | Service | Notes |
|---|---|---|
| Nodes | managed node groups in 3 Availability Zones | the gateways spread across them |
| Way in | AWS Load Balancer Controller, an ALB (`className: alb`) | one ALB for both hosts (`group.name`), 900 s idle timeout, certificate from ACM |
| PostgreSQL | RDS for PostgreSQL 16, Multi-AZ | `sslmode=verify-full` with the RDS CA bundle in `DATABASE_URL` |
| Valkey | ElastiCache for Valkey, cluster mode off, a replica, in-transit encryption | `gateway.quota.valkey.url` and `control-plane.valkey.url`: `rediss://master.<name>...:6379/0` |
| Secrets | Secrets Manager, read by the External Secrets Operator through IRSA or Pod Identity | `externalSecrets.secretStoreRef` |
| Network policies | the VPC CNI's network policy agent (`enableNetworkPolicy: "true"`) | `ingressFrom`: the VPC's CIDR (target-type ip) |

## Install

```sh
helm install stratum oci://ghcr.io/getstratum/charts/stratum -n stratum --create-namespace \
  -f values-prod.yaml -f platforms/eks.yaml \
  --set global.domain=stratum.example.com \
  --set-string 'expose.annotations.alb\.ingress\.kubernetes\.io/certificate-arn=arn:aws:acm:...' \
  --set gateway.quota.valkey.url=rediss://master.stratum.xxxxxx.use1.cache.amazonaws.com:6379/0 \
  --set control-plane.valkey.url=rediss://master.stratum.xxxxxx.use1.cache.amazonaws.com:6379/0 \
  --set 'networkPolicy.ingressFrom[0].ipBlock.cidr=10.20.0.0/16' \
  --set 'gateway.gateway.trustedProxies={10.20.0.0/16}'
```

Then point `consola.` and `gateway.` at the ALB (Route 53 alias).

## Claude in Amazon Bedrock with no keys

A Claude in Amazon Bedrock configuration with no credential (ADR-0035)
makes the gateways sign with the IAM role they run as. The gateway chart
already runs them as a Kubernetes service account of their own; give it a
fixed name, and the role either way:

```sh
helm upgrade stratum ... --set gateway.serviceAccount.name=stratum-gateway

# EKS Pod Identity (the agent add-on installed): no annotation.
aws eks create-pod-identity-association --cluster-name my-cluster \
  --namespace stratum --service-account stratum-gateway \
  --role-arn arn:aws:iam::123456789012:role/stratum-gateway

# Or IAM roles for service accounts (an OIDC provider for the cluster):
helm upgrade stratum ... --set-string 'gateway.serviceAccount.annotations.eks\.amazonaws\.com/role-arn=arn:aws:iam::123456789012:role/stratum-gateway'
```

The role needs `bedrock-mantle:CreateInference` (and access to the models
in Bedrock), and a trust policy for `pods.eks.amazonaws.com` (Pod
Identity) or for the cluster's OIDC provider and
`system:serviceaccount:stratum:stratum-gateway` (IRSA). EKS injects the
environment the gateway reads (`AWS_CONTAINER_CREDENTIALS_FULL_URI` or
`AWS_WEB_IDENTITY_TOKEN_FILE` and `AWS_ROLE_ARN`); the gateway's
NetworkPolicy leaves its way out open, so it reaches the Pod Identity agent
and STS. A gateway with no identity sends nothing and says so in its log
(`502 provider_credential_failed`).

Not yet installed on EKS by the project: rendered in CI.
