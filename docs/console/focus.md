# The AI cost in FOCUS

FinOps tools read cost in FOCUS, the FinOps Open Cost and Usage
Specification: the format AWS, Azure, Google Cloud and Oracle export their
bills in. The console exports the organization's AI cost in the same
format, version **1.4** (Cost and Usage dataset), so Vantage, CloudZero,
Apptio Cloudability, Finout or a data warehouse put it next to the cloud
bill without a connector of their own.

- **Consumo → Exportar FOCUS**: the period chosen, as CSV.
- **API v1**: `GET /api/v1/usage/focus?period=2026-11` (or `from` and `to`,
  up to 93 days), with `usage.read`; and its Schema metadata (FOCUS §5.4:
  version, columns and their types) at `GET /api/v1/usage/focus/schema`.
  A scheduled job that reads the month that ended on the 1st of each month
  is the usual integration.

A team manager gets their team's; Owner, Admin and Auditor, the whole
organization's.

## The rows

One row per UTC day, team, agent or application, provider, model and
**meter**: input tokens, cached input tokens read, cache write tokens,
output tokens, images, seconds of audio. What people used with their own
key goes together, never by person.

| Column | What Stratum puts |
|---|---|
| `ChargeCategory` / `ChargeFrequency` | `Usage` / `Usage-Based` |
| `ChargePeriodStart` / `End` | The UTC day, start inclusive, end exclusive |
| `BillingPeriodStart` / `End` | The calendar month of the day |
| `BilledCost`, `EffectiveCost`, `ContractedCost` | The cost, in USD, at the organization's price (its own when it set one in Modelos, else the catalog's) |
| `ListCost`, `ListUnitPrice` | At the catalog's price; the organization's when the model is not in the catalog |
| `ConsumedQuantity` / `ConsumedUnit` | Tokens, images or seconds |
| `PricingQuantity` / `PricingUnit` | Per `1000000 Tokens`, `Images` or `Minutes` |
| `ServiceCategory` / `ServiceSubcategory` | `AI and Machine Learning` / `Generative AI` |
| `ServiceName` | The provider as configured (OpenAI, Azure OpenAI, Anthropic...) |
| `ServiceProviderName`, `HostProviderName`, `InvoiceIssuerName` | The company that sells it (Microsoft for Azure OpenAI, Google for Gemini); the organization itself for self-hosted models (Ollama, custom providers) |
| `BillingAccountId` / `Name` | The provider's configuration in the console |
| `SubAccountId` / `Name` / `Type` | The team, `Team` |
| `ResourceId` / `ResourceName` / `ResourceType` | `provider/model`, the model, `Model` |
| `SkuId`, `SkuPriceId`, `SkuMeter` | `provider/model:meter`, and the meter's name |
| `SkuPriceDetails` | `{ "ModelId", "TokenDirection", "TokenCacheAction" }`, the properties FOCUS 1.5 names for AI |
| `x_AgentId`, `x_AgentName`, `x_AgentKind` | The agent or application whose key made the requests; `agent` or `application` |
| `x_Requests`, `x_UnpricedRequests` | Requests in the row; of them, those of a model without a price |

Columns FOCUS makes conditional on something Stratum does not have
(regions, commitment discounts, invoices, capacity reservations, tags) are
present and empty.

## What the cost is

It is Stratum's estimate, the same as Consumo shows: tokens at the price the
request was recorded with. Stratum does not invoice; the provider bills the
organization, and its bill is the truth. `BilledCost` is what the provider is
expected to bill for these requests.

Each request keeps one cost. A row's cost is that of its group (day, team,
agent, provider, model) split among its meters by what each costs at
today's prices, so the meters of a group add up to what was recorded, even
when a price changed during the month.

A model without a price counts its tokens at cost 0, with
`x_UnpricedRequests`: set its price in Modelos so the next ones count.
Refused requests used nothing and have no row.
