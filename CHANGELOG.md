# Changelog

## [1.5.0](https://github.com/getstratum/stratum/compare/v1.4.0...v1.5.0) (2026-12-31)


### Features

* **console:** alerts for provider signals and gateway capacity ([#282](https://github.com/getstratum/stratum/issues/282)) ([ea7141b](https://github.com/getstratum/stratum/commit/ea7141b226942537229ec761123c0cdc8884fc96))
* **console:** gateway groups in Consumo, and an agent's group through the API v1 ([#285](https://github.com/getstratum/stratum/issues/285)) ([8ec2ee3](https://github.com/getstratum/stratum/commit/8ec2ee34295cf4843532928938762921586ee9ce))
* **console:** what the prompt cache saved, per team, agent and policy ([#279](https://github.com/getstratum/stratum/issues/279)) ([c6ee1dc](https://github.com/getstratum/stratum/commit/c6ee1dce3ea988243303c7e875114610b6e2e27a))
* **gateway:** Claude in Amazon Bedrock, with an API key, an access key or the gateway's AWS identity ([#286](https://github.com/getstratum/stratum/issues/286)) ([5f14210](https://github.com/getstratum/stratum/commit/5f14210bbd59b512380ba6ae8af32a7c91521b47))


### Bug Fixes

* **deps:** 1 actualización de dependencias ([#281](https://github.com/getstratum/stratum/issues/281)) ([e3dea7b](https://github.com/getstratum/stratum/commit/e3dea7bc65943433e4174bfc4556419157103ab1))
* **deps:** 2 actualizaciones de dependencias ([b392ceb](https://github.com/getstratum/stratum/commit/b392cebc8e1f52ee69e97c9f96ad8b8aa074a403))
* **deps:** 2 actualizaciones de dependencias ([#283](https://github.com/getstratum/stratum/issues/283)) ([6a72207](https://github.com/getstratum/stratum/commit/6a722077d3387b7aae3c0bac952342f0ae2dba61))

## [1.4.0](https://github.com/getstratum/stratum/compare/v1.3.0...v1.4.0) (2026-12-26)


### Features

* a route between two configurations of one provider; Anthropic in OpenAI-format routes ([#270](https://github.com/getstratum/stratum/issues/270)) ([e8e4d31](https://github.com/getstratum/stratum/commit/e8e4d318c82516ae02f4be452ade4ec86156cfbe))
* Claude on Google Cloud, Vertex AI and the Anthropic-managed API (ADR-0032) ([#271](https://github.com/getstratum/stratum/issues/271)) ([da5d06c](https://github.com/getstratum/stratum/commit/da5d06ce11a5794da6b20a83bc2a03face483031))
* **console:** a service token's missing permission, shown and added where it is ([#249](https://github.com/getstratum/stratum/issues/249)) ([24e0954](https://github.com/getstratum/stratum/commit/24e09545af6ef1a7cb84a87b9bacec99bf7d31b4))
* **console:** an action per kind of personal data in policies ([#238](https://github.com/getstratum/stratum/issues/238)) ([f3937f2](https://github.com/getstratum/stratum/commit/f3937f2d75053e8cf3244f6ed265aebc907c98f6))
* **console:** colors as tokens, one place for a theme or a brand ([#240](https://github.com/getstratum/stratum/issues/240)) ([78084a5](https://github.com/getstratum/stratum/commit/78084a55b7ffdb30bc0356ccbb09bc4a422e957f))
* **console:** connectors, packages of MCP servers per provider kept current by a feed ([#236](https://github.com/getstratum/stratum/issues/236)) ([78ad666](https://github.com/getstratum/stratum/commit/78ad66624ff36254ebf698e24d955e54b2a41e33))
* **console:** gateway groups, and several configurations of one provider ([#244](https://github.com/getstratum/stratum/issues/244)) ([3e5c7c4](https://github.com/getstratum/stratum/commit/3e5c7c4b0b56073faae399a92c0bbbb43ae936d4))
* **console:** SSO can ask for each person's data, and an MCP server can use each person's own account ([#232](https://github.com/getstratum/stratum/issues/232)) ([9159732](https://github.com/getstratum/stratum/commit/91597328636e98a130026bcf5908528c217862f0))
* **console:** the new look, light and dark (rediseño) ([#241](https://github.com/getstratum/stratum/issues/241)) ([d5ef741](https://github.com/getstratum/stratum/commit/d5ef74145b3cdf70854eb2d4ca20144917f178b0))
* **console:** the organization's brand (Marca), for the console and its apps ([#245](https://github.com/getstratum/stratum/issues/245)) ([1b5225c](https://github.com/getstratum/stratum/commit/1b5225c2b5325255e2d713213454329434172592))
* **gateway:** an action per kind of personal data (pii_types) ([#237](https://github.com/getstratum/stratum/issues/237)) ([3eb8259](https://github.com/getstratum/stratum/commit/3eb82591a424ec5c82d81206943e4288e3679319))
* **gateway:** ask providers to cache the prompt when the request does not ([#259](https://github.com/getstratum/stratum/issues/259)) ([4b66dc7](https://github.com/getstratum/stratum/commit/4b66dc7ccccef6ac73f3c861be33b29634a7ff3d))
* **gateway:** fall back to the same model at another provider (ADR-0034) ([#278](https://github.com/getstratum/stratum/issues/278)) ([c30a61e](https://github.com/getstratum/stratum/commit/c30a61e9588c6e66d5cc286224514ecd27551e9a))
* **gateway:** its own provider signal, a route's slow model goes last (ADR-0033) ([#273](https://github.com/getstratum/stratum/issues/273)) ([be90a8d](https://github.com/getstratum/stratum/commit/be90a8d9dd286cc5e5ad355d6aa435598f839f64))
* **gateway:** MCP servers whose credential is each person's own account ([#233](https://github.com/getstratum/stratum/issues/233)) ([3f9acb6](https://github.com/getstratum/stratum/commit/3f9acb601b1baa0f306425c627360303b5ab5069))
* **gateway:** mutual TLS to the control plane, for gateways outside its network ([#243](https://github.com/getstratum/stratum/issues/243)) ([d205187](https://github.com/getstratum/stratum/commit/d20518727dbc92e27ed6bc0d4c2b6391effa8d9f))
* **gateway:** provider signals from an outside source, near real time (ADR-0033) ([#276](https://github.com/getstratum/stratum/issues/276)) ([5ee3f33](https://github.com/getstratum/stratum/commit/5ee3f33758e15c74b52b94fe4dfb78dbc14b8aec))
* provider signals, a route's order changed ahead of a failure (ADR-0033) ([#272](https://github.com/getstratum/stratum/issues/272)) ([837bbc6](https://github.com/getstratum/stratum/commit/837bbc656f92a0bdb5dc88df159a762ffd6c42d3))
* the gateway's capacity, measured; its limits and minimum, shown ([#261](https://github.com/getstratum/stratum/issues/261)) ([1bfac6d](https://github.com/getstratum/stratum/commit/1bfac6d80f5e5a5e54fbfe875b47607fd14267ca))
* what a provider promises about the data, and policies that require it ([#255](https://github.com/getstratum/stratum/issues/255)) ([dbbf260](https://github.com/getstratum/stratum/commit/dbbf260fd9b463ab9528f8dc6563840275342814))
* what the gateway itself adds to a request, measured and shown ([#260](https://github.com/getstratum/stratum/issues/260)) ([82ae30a](https://github.com/getstratum/stratum/commit/82ae30aa9ff59ee814f0d9ec17bbed059a45a123))
* which rules decided each request (policy, configuration and decision services' versions) ([#252](https://github.com/getstratum/stratum/issues/252)) ([b3f0509](https://github.com/getstratum/stratum/commit/b3f0509369e3552cf2b81eea0dbe2837d716d7d0))


### Bug Fixes

* **console:** a brand's logo with transparent margins showed tiny ([#248](https://github.com/getstratum/stratum/issues/248)) ([9c41700](https://github.com/getstratum/stratum/commit/9c417000b874ac455088c20b1d24a58560e34ffd))
* **console:** Consumo breaks with more than five groups ([#247](https://github.com/getstratum/stratum/issues/247)) ([8f3cc59](https://github.com/getstratum/stratum/commit/8f3cc59c45df4bf32d1b4224cb577838bf35c9b9))
* **deps:** 1 actualización de dependencias ([c107f77](https://github.com/getstratum/stratum/commit/c107f772ae305ab6a3c0f2c3417741f6d7c19093))
* **deps:** 1 actualización de dependencias ([a6e0eb5](https://github.com/getstratum/stratum/commit/a6e0eb5e0fdcd63ceed81606f5d2afcf91e0bde4))
* **deps:** 2 actualizaciones de dependencias ([#251](https://github.com/getstratum/stratum/issues/251)) ([6f30b6b](https://github.com/getstratum/stratum/commit/6f30b6ba82762a2809a458233efa3fa7650ffef7))
* **deps:** 2 actualizaciones de dependencias ([#268](https://github.com/getstratum/stratum/issues/268)) ([e581947](https://github.com/getstratum/stratum/commit/e581947e9cbeab14ca7308e0e7298e90f0bbc6e3))
* **deps:** 3 actualizaciones de dependencias ([b37d0aa](https://github.com/getstratum/stratum/commit/b37d0aab3ca22e321fbb6a137b76aabbdf984e53))
* **deps:** 3 actualizaciones de dependencias ([5b1c788](https://github.com/getstratum/stratum/commit/5b1c78804745b5d21585aa2c596e775188b11800))
* **deps:** 4 actualizaciones de dependencias ([00dc604](https://github.com/getstratum/stratum/commit/00dc604e861cccd87f8fdd275ecdf0694007dac0))
* **deps:** 4 actualizaciones de dependencias ([78be9a3](https://github.com/getstratum/stratum/commit/78be9a312c0ef2a795f764d9cdff19bd9863a35d))
* **deps:** 5 actualizaciones de dependencias ([b71ea6e](https://github.com/getstratum/stratum/commit/b71ea6ef306438f08abb097360c60385211b59f2))
* **gateway:** an MCP server refusing a session or its tool list is recorded ([#235](https://github.com/getstratum/stratum/issues/235)) ([3a8f152](https://github.com/getstratum/stratum/commit/3a8f1524c234ed775cab5570c7151e9211914cef))
* **gateway:** read per-kind personal data actions as the console sends them ([#256](https://github.com/getstratum/stratum/issues/256)) ([efc5c4d](https://github.com/getstratum/stratum/commit/efc5c4d504757fed3f04adafefcaafd396216d6b))


### Performance Improvements

* **gateway:** a repeated message is not scanned again; the bench runs twice ([#264](https://github.com/getstratum/stratum/issues/264)) ([80ab43b](https://github.com/getstratum/stratum/commit/80ab43b6e747d353339d3051449effebcc9ae6a0))
* **gateway:** long requests are not rebuilt; PII and DLP walk the bytes ([#265](https://github.com/getstratum/stratum/issues/265)) ([bb1042e](https://github.com/getstratum/stratum/commit/bb1042e05ea748cbd41aa082fd32b12e7812abee))
* **gateway:** PII and DLP scan only what could match, in one pass ([#263](https://github.com/getstratum/stratum/issues/263)) ([3d9e772](https://github.com/getstratum/stratum/commit/3d9e7720166b4bad26a513d2718a2161c2e8578d))

## [1.3.0](https://github.com/getstratum/stratum/compare/v1.2.0...v1.3.0) (2026-12-10)


### Features

* an MCP server can be always available in applications ([#225](https://github.com/getstratum/stratum/issues/225)) ([86dc741](https://github.com/getstratum/stratum/commit/86dc7417c58396358b107209327fa358b594a00e))
* an MCP server's credential can be a Google service account acti… ([#224](https://github.com/getstratum/stratum/issues/224)) ([5d9b960](https://github.com/getstratum/stratum/commit/5d9b960cc2b143a8963f0ead2aadb8eeb3760aab))
* **console:** a policy points out MCP tool names the server does not offer ([#222](https://github.com/getstratum/stratum/issues/222)) ([12e01e1](https://github.com/getstratum/stratum/commit/12e01e10ec245587958e251f635577d7171fe1b5))
* **console:** Agentes hides the deactivated agents until asked ([#215](https://github.com/getstratum/stratum/issues/215)) ([f009f1d](https://github.com/getstratum/stratum/commit/f009f1d3f1f4715e0a4bb7976fc15bff48d3f636))
* **console:** MCP tool calls in their own tab of Consumo, not among models ([#217](https://github.com/getstratum/stratum/issues/217)) ([369f10c](https://github.com/getstratum/stratum/commit/369f10c988bd35fb1032d02491a60c7e079297f9))
* **console:** people who sign in with SSO can wait for an admin's approval ([#223](https://github.com/getstratum/stratum/issues/223)) ([9ef876e](https://github.com/getstratum/stratum/commit/9ef876ed2b7bb92855662da437397d99244e48ce))
* **mock-llm:** a model that calls tools, for tests of applications with tools ([#227](https://github.com/getstratum/stratum/issues/227)) ([0232b80](https://github.com/getstratum/stratum/commit/0232b805f600f2990056fc30ac449aaaa1095e9c))


### Bug Fixes

* **console:** Inicio and the usage report leave MCP tool calls out of models ([#218](https://github.com/getstratum/stratum/issues/218)) ([5053b53](https://github.com/getstratum/stratum/commit/5053b53e4080ea192a859eb3e26cf092c40aa262))
* **console:** SSO asks the provider again when it answers for someone else ([#219](https://github.com/getstratum/stratum/issues/219)) ([754b4ef](https://github.com/getstratum/stratum/commit/754b4ef9ce08db3f65fa0e677bfb900e05addc63))
* **deps:** 1 actualización de dependencias ([7e461e6](https://github.com/getstratum/stratum/commit/7e461e61522155cf188b73df3452ce86b97d9961))

## [1.2.0](https://github.com/getstratum/stratum/compare/v1.1.0...v1.2.0) (2026-12-09)


### Features

* **console:** a plan may say how many automations a team keeps active ([#206](https://github.com/getstratum/stratum/issues/206)) ([c211a4d](https://github.com/getstratum/stratum/commit/c211a4d746902f0ee3d7d23f3b6cb829b716fa81))
* **console:** a policy can have no monthly token quota ([#211](https://github.com/getstratum/stratum/issues/211)) ([2ae3417](https://github.com/getstratum/stratum/commit/2ae34174c7b2ba48f285ce99bafe0900d3150465))


### Bug Fixes

* **deploy:** what the on-premise test on GKE found ([#213](https://github.com/getstratum/stratum/issues/213)) ([d3de303](https://github.com/getstratum/stratum/commit/d3de3033c672b2aac7bb995b3a24e10934ebb121))
* **deps:** 2 actualizaciones de dependencias ([#204](https://github.com/getstratum/stratum/issues/204)) ([7ceafb7](https://github.com/getstratum/stratum/commit/7ceafb71de561c9a368f6e69eb755b36ce76aa17))
* **deps:** 3 actualizaciones de dependencias ([8497889](https://github.com/getstratum/stratum/commit/8497889253146ccfefa2f3504a6090c889995648))
* **deps:** 3 actualizaciones de dependencias ([44d446c](https://github.com/getstratum/stratum/commit/44d446cd6571a490e118573101820aaf40122531))
* **gateway:** count the tokens of streams that recorded none ([#209](https://github.com/getstratum/stratum/issues/209)) ([d384178](https://github.com/getstratum/stratum/commit/d3841783d94195bf338a81065d30291674bdc996))
* **gateway:** list custom providers' models in /v1/models ([#212](https://github.com/getstratum/stratum/issues/212)) ([885e152](https://github.com/getstratum/stratum/commit/885e1529b52eea6d75333adf5bd98d0c4cc9bc64))

## [1.1.0](https://github.com/getstratum/stratum/compare/v1.0.0...v1.1.0) (2026-12-07)


### Features

* an MCP server's credential can be a GitHub App (ADR-0025) ([#205](https://github.com/getstratum/stratum/issues/205)) ([fc08d88](https://github.com/getstratum/stratum/commit/fc08d882151bf9e3be6a31246d10a7b5b68ec798))


### Bug Fixes

* **deps:** 1 actualización de dependencias ([c37ed84](https://github.com/getstratum/stratum/commit/c37ed84071a87671fb4ee191beff0ac71ec53f22))

## [1.0.0](https://github.com/getstratum/stratum/compare/v0.9.0...v1.0.0) (2026-12-03)


### Features

* "Mi organización", and what the plan fixes, in the organization's console ([#154](https://github.com/getstratum/stratum/issues/154)) ([65b572a](https://github.com/getstratum/stratum/commit/65b572a9f0dd5b12183e73a2f23271ef35a4bd53))
* a suspended organization is refused by its gateways too ([#148](https://github.com/getstratum/stratum/issues/148)) ([673e13a](https://github.com/getstratum/stratum/commit/673e13a2554f5c1e5f36e88ce1a133048e3929bd))
* an agent reports a problem through the gateway ([#171](https://github.com/getstratum/stratum/issues/171)) ([e7a10a7](https://github.com/getstratum/stratum/commit/e7a10a765485cdaedf53d33088344ba4962b5d1a))
* **console:** a language for each person and organization, for the applications ([#175](https://github.com/getstratum/stratum/issues/175)) ([4b46d87](https://github.com/getstratum/stratum/commit/4b46d8763a7e4beb1e3e9351cd4b609b59fbeaea))
* **console:** API v1 for integrations, with its OpenAPI 3.1 contract ([#178](https://github.com/getstratum/stratum/issues/178)) ([d82a94f](https://github.com/getstratum/stratum/commit/d82a94f656b3a71a157e35c27d435888b9bf347a))
* **console:** bootstrap declares what applications next to the console need ([#173](https://github.com/getstratum/stratum/issues/173)) ([b0012b0](https://github.com/getstratum/stratum/commit/b0012b04a496be92829e38a244a4d8076ceb6121))
* **console:** neutral Spanish; integrations and agents read English ([#177](https://github.com/getstratum/stratum/issues/177)) ([f73c175](https://github.com/getstratum/stratum/commit/f73c175764b3009f4fbaf9d691a393d30a1a171c))
* **console:** OAuth 2.0 client credentials for the API v1 ([#186](https://github.com/getstratum/stratum/issues/186)) ([b877dd1](https://github.com/getstratum/stratum/commit/b877dd110d0f7e7e79e4409d3451f31ef04ff6c6))
* **console:** one sign-in for the console and its applications ([#190](https://github.com/getstratum/stratum/issues/190)) ([6412af5](https://github.com/getstratum/stratum/commit/6412af5c3b1886ab8afc21ac0ddf4e38b3358478))
* **console:** personal data and credentials in each policy ([#159](https://github.com/getstratum/stratum/issues/159)) ([cd44ab3](https://github.com/getstratum/stratum/commit/cd44ab36642e1fac2f71bf6b6960031184e465da))
* **console:** personal data and credentials in each policy ([#160](https://github.com/getstratum/stratum/issues/160)) ([362c5c8](https://github.com/getstratum/stratum/commit/362c5c87a0f1002e4d2ffb6aac07e8a861e57f0d))
* **console:** service tokens only through /api/v1; its rate limit shared through Valkey ([#179](https://github.com/getstratum/stratum/issues/179)) ([f91952e](https://github.com/getstratum/stratum/commit/f91952e7ef175e53a374a5bb93c14a408d7a9d86))
* **console:** signed webhooks of the organization's events ([#182](https://github.com/getstratum/stratum/issues/182)) ([179f258](https://github.com/getstratum/stratum/commit/179f2584d0d94fe68fd3f98ed5f9121f45023daa))
* **console:** the AI cost in FOCUS 1.4, for FinOps tools ([#197](https://github.com/getstratum/stratum/issues/197)) ([11bb5a7](https://github.com/getstratum/stratum/commit/11bb5a7981c7fa86cb970e9642ec68eb18c58e7c))
* **console:** the API v1 as an MCP server, for agents that administer Stratum ([#196](https://github.com/getstratum/stratum/issues/196)) ([2cd46fb](https://github.com/getstratum/stratum/commit/2cd46fb6e0dd2ec93b51e45e3aac0d17080e09e8))
* **console:** the audit log records OAuth clients' tokens only when asked ([#187](https://github.com/getstratum/stratum/issues/187)) ([c0c28de](https://github.com/getstratum/stratum/commit/c0c28de6e5820e8b651279930cd4054878fd256a))
* **console:** the console in English ([#176](https://github.com/getstratum/stratum/issues/176)) ([d80839b](https://github.com/getstratum/stratum/commit/d80839bfce0f944046dce60264c8f56aab66de46))
* **console:** the organization's figures for Prometheus, with Grafana dashboards and alerting rules ([#180](https://github.com/getstratum/stratum/issues/180)) ([ba4341e](https://github.com/getstratum/stratum/commit/ba4341e5017299bd52f4a5201b6d69227db6ab05))
* **console:** usable on a phone ([#158](https://github.com/getstratum/stratum/issues/158)) ([3e49b04](https://github.com/getstratum/stratum/commit/3e49b046f978bbad6a7379c9dbae0dbcc1bf9cbb))
* **console:** webhooks to PagerDuty, Opsgenie and Teams; limits and refusals as events ([#185](https://github.com/getstratum/stratum/issues/185)) ([13efac4](https://github.com/getstratum/stratum/commit/13efac4313177cc86cc23e9fca799db57918f6c1))
* delete an organization in two steps, with a platform audit log ([#151](https://github.com/getstratum/stratum/issues/151)) ([293bc9e](https://github.com/getstratum/stratum/commit/293bc9efa65fae00feb83a556b328395fd860512))
* **deploy:** one chart for demo, non-production and production ([#172](https://github.com/getstratum/stratum/issues/172)) ([7f0e22d](https://github.com/getstratum/stratum/commit/7f0e22d1ff6d28639d8521514351632b32609094))
* **deploy:** what a chart on top of this one needs from it ([#201](https://github.com/getstratum/stratum/issues/201)) ([e75e489](https://github.com/getstratum/stratum/commit/e75e489c8d7dcbf5ed553d87489033352ec03645))
* external guardrails on what goes to a model and what comes back (ADR-0024) ([#194](https://github.com/getstratum/stratum/issues/194)) ([e301b3c](https://github.com/getstratum/stratum/commit/e301b3cfce25287ad162d075544b009e8b95e489))
* **gateway:** a streamed answer is checked by the guardrails in parts (ADR-0024) ([#195](https://github.com/getstratum/stratum/issues/195)) ([76e287d](https://github.com/getstratum/stratum/commit/76e287d069e20e8729b15776bdcfbaf3ae1a13c5))
* **gateway:** MCP 2026-07-28, without sessions, in the proxy and the catalog (ADR-0023) ([#193](https://github.com/getstratum/stratum/issues/193)) ([c17fa84](https://github.com/getstratum/stratum/commit/c17fa84ca01c90063999697c1c26436f0639667f))
* **gateway:** push the metrics over OTLP, with the GenAI conventions' names ([#181](https://github.com/getstratum/stratum/issues/181)) ([d84775e](https://github.com/getstratum/stratum/commit/d84775ebe4530240ada62df34ebccf9c75eef65b))
* invitations, for an organization's first Owner and for its people ([#153](https://github.com/getstratum/stratum/issues/153)) ([6bff7e9](https://github.com/getstratum/stratum/commit/6bff7e9b5cc1915b067e703ff6fa2ce8c3c7eb06))
* plan limits per organization ([#150](https://github.com/getstratum/stratum/issues/150)) ([0e12e26](https://github.com/getstratum/stratum/commit/0e12e26461d22d718c4715e3857087aef2e771a4))
* platform API to manage organizations from outside them ([#152](https://github.com/getstratum/stratum/issues/152)) ([f647367](https://github.com/getstratum/stratum/commit/f647367069df041f7c565d16a1deb2d5c978c77d))
* the catalog kept current — providers listed daily, models that retire are told ([#166](https://github.com/getstratum/stratum/issues/166)) ([661f031](https://github.com/getstratum/stratum/commit/661f03145e72d94aaabbe7cf10f30031077c7e1a))
* the paid functions each organization's plan includes, for Enterprise to read ([#155](https://github.com/getstratum/stratum/issues/155)) ([b913642](https://github.com/getstratum/stratum/commit/b91364270feb9c9efc7da29ef59a21646161743e))
* where each request came from — the client's address and User-Agent in Requests ([#170](https://github.com/getstratum/stratum/issues/170)) ([aa22595](https://github.com/getstratum/stratum/commit/aa22595f0b7c9e489cbb2a7796463eb9781217f4))


### Bug Fixes

* **ci:** a catalog change skips the jobs instead of not running them ([#169](https://github.com/getstratum/stratum/issues/169)) ([4d6bad9](https://github.com/getstratum/stratum/commit/4d6bad92b5dd2dd1d58722e8f3f63d5b1e596d17))
* **console:** modals close only when asked; Owners and Auditors without a team sign in to applications ([#162](https://github.com/getstratum/stratum/issues/162)) ([0d42605](https://github.com/getstratum/stratum/commit/0d426052d1b9e8a2f291115e37520f790e91e638))
* **console:** modals close only when asked; Owners and Auditors without a team sign in to applications ([#163](https://github.com/getstratum/stratum/issues/163)) ([dee52b2](https://github.com/getstratum/stratum/commit/dee52b2e16cb80e461bfa523cba62167f9206790))
* **console:** SSO setup says which issuer to type when the provider's differs ([#189](https://github.com/getstratum/stratum/issues/189)) ([68d36ae](https://github.com/getstratum/stratum/commit/68d36aec676e73e788f42a0b697c9760e2fe2d6c))
* **console:** SSO with a provider whose issuer ends in a slash (Auth0) ([#188](https://github.com/getstratum/stratum/issues/188)) ([cb88d68](https://github.com/getstratum/stratum/commit/cb88d68a26deb54d04e9fb9a3977512fc7848ff8))
* **console:** what axe-core found against WCAG 2.2 AA, and axe in the e2e ([#164](https://github.com/getstratum/stratum/issues/164)) ([ee4cbf8](https://github.com/getstratum/stratum/commit/ee4cbf882420818e1b8f8a25d4c25d9f80b5096c))
* **deps:** 1 actualización de dependencias ([1d1b9ab](https://github.com/getstratum/stratum/commit/1d1b9aba421f1e69bbfccf6e998f42f55891900f))
* **deps:** 1 actualización de dependencias ([37beb3a](https://github.com/getstratum/stratum/commit/37beb3a19fd07a32febde2c3583bdc7197b27158))
* **deps:** 1 actualización de dependencias ([a1b9061](https://github.com/getstratum/stratum/commit/a1b9061f08910f710895ef86853757f3b553b1e2))
* **deps:** 1 actualización de dependencias ([#167](https://github.com/getstratum/stratum/issues/167)) ([907afc6](https://github.com/getstratum/stratum/commit/907afc65bcb74bcdf0b935317de9ea7f1dee6c4b))
* **deps:** 1 actualización de dependencias ([#192](https://github.com/getstratum/stratum/issues/192)) ([23eb75c](https://github.com/getstratum/stratum/commit/23eb75c6bca0efe4f7e171b035ea6aad5a88027c))
* **deps:** 13 actualizaciones de dependencias ([e9e00e1](https://github.com/getstratum/stratum/commit/e9e00e11d7f5657599e370906670e4d796ee3a26))
* **deps:** 2 actualizaciones de dependencias ([b29ace7](https://github.com/getstratum/stratum/commit/b29ace7286ecf3ce9d446be25e7697b093880099))
* **gateway,console:** the prompt cache is counted and priced ([#165](https://github.com/getstratum/stratum/issues/165)) ([3df4dd4](https://github.com/getstratum/stratum/commit/3df4dd412ed899ee4b31f9699b03218bdbb6ad03))


### Documentation

* release 1.0, with what it promises to keep stable ([7ae992d](https://github.com/getstratum/stratum/commit/7ae992deb0af3aa5f74b778596ffe8b47934d56d))

## [0.9.0](https://github.com/getstratum/stratum/compare/v0.8.0...v0.9.0) (2026-11-19)


### Features

* an agent's results by version of its instructions (X-Stratum-Agent-Version) ([#145](https://github.com/getstratum/stratum/issues/145)) ([85ebf4c](https://github.com/getstratum/stratum/commit/85ebf4c5a9da12e740fd181397eb2bd909b383d8))
* an agent's results: its tasks, how they ended, what each one cost (ADR-0019) ([#142](https://github.com/getstratum/stratum/issues/142)) ([8fc3b5d](https://github.com/getstratum/stratum/commit/8fc3b5da86010aa03559ef6367ac595ed37dbe93))
* **console:** an agent's results over the last day too ([#143](https://github.com/getstratum/stratum/issues/143)) ([d28fc37](https://github.com/getstratum/stratum/commit/d28fc374be3ab6256a132fdc28682cab825d3332))
* **console:** each agent's last request, in Agentes and in GET /api/agents ([#141](https://github.com/getstratum/stratum/issues/141)) ([561bc2d](https://github.com/getstratum/stratum/commit/561bc2d28be27917dff2354be157971ffb2dce3e))
* gateways report each MCP server's tools; the console keeps them for whoever administers the servers ([#146](https://github.com/getstratum/stratum/issues/146)) ([29ee238](https://github.com/getstratum/stratum/commit/29ee2381361b0db04f29830fd7ccce03f86b5d28))


### Bug Fixes

* **release:** a chart push that fails fails the release ([#139](https://github.com/getstratum/stratum/issues/139)) ([13ef709](https://github.com/getstratum/stratum/commit/13ef70964f05cfe9ffc9a76b732c5291b1da1095))

## [0.8.0](https://github.com/getstratum/stratum/compare/v0.7.0...v0.8.0) (2026-11-17)


### Features

* **console:** an eye to see the password or key being typed ([#136](https://github.com/getstratum/stratum/issues/136)) ([8dd308b](https://github.com/getstratum/stratum/commit/8dd308b130a13c5327737466a3bb008cae303711))
* **console:** Requests says who an agent acted for, why a request was refused, and its labels ([#133](https://github.com/getstratum/stratum/issues/133)) ([956855d](https://github.com/getstratum/stratum/commit/956855d705e19413273dc5a7c4c1b58f5ff9d615))
* **gateway:** GET /v1/stratum/mcp, the MCP servers a caller may use ([#129](https://github.com/getstratum/stratum/issues/129)) ([c9fde19](https://github.com/getstratum/stratum/commit/c9fde198beb394e47a68be71a22883677c718d49))
* **gateway:** MCP tool calls go through the decision services (ADR-0017) ([#127](https://github.com/getstratum/stratum/issues/127)) ([56d7bf9](https://github.com/getstratum/stratum/commit/56d7bf992df9b236f1587069d48ec3d5322a7bf5))
* images and transcriptions through the gateway, priced per image and per minute (ADR-0018) ([#137](https://github.com/getstratum/stratum/issues/137)) ([aa481a8](https://github.com/getstratum/stratum/commit/aa481a8295a39ce3c1a6cc1977bff0266afe98de))
* what a chat model can do besides text — read images, call tools ([#128](https://github.com/getstratum/stratum/issues/128)) ([4eaa223](https://github.com/getstratum/stratum/commit/4eaa223072ea354cb51e73094203ca60cf59d281))


### Bug Fixes

* **console:** Realtime models are not transcriptions; Precio says what no price means ([#138](https://github.com/getstratum/stratum/issues/138)) ([17504c8](https://github.com/getstratum/stratum/commit/17504c81016a8e2e6e830d6424650997e7bb3788))
* **demo:** the mock LLM image builds with its MCP server ([#124](https://github.com/getstratum/stratum/issues/124)) ([52701b9](https://github.com/getstratum/stratum/commit/52701b93b64e86d638f5d246d9e33b0e340271bd))
* **gateway:** DLP does not take names made of words for API keys ([#131](https://github.com/getstratum/stratum/issues/131)) ([ee5f88d](https://github.com/getstratum/stratum/commit/ee5f88d10816ae7497f705453b574c8a1cd31924))
* **gateway:** MCP requests keep the application's labels ([#135](https://github.com/getstratum/stratum/issues/135)) ([49c3f80](https://github.com/getstratum/stratum/commit/49c3f80f0b9ecd5ff096060b5e92a2dc7e5db86b))
* **gateway:** MCP tool calls fail closed when the decision services do not answer ([#132](https://github.com/getstratum/stratum/issues/132)) ([c0a42f5](https://github.com/getstratum/stratum/commit/c0a42f51b4096aa4483380e6f63314951889da81))
* **gateway:** PII and DLP skip the ids and signatures of tool calls ([#130](https://github.com/getstratum/stratum/issues/130)) ([c6e5f5a](https://github.com/getstratum/stratum/commit/c6e5f5a13a30731d4f647357e9b8d964f5d344c2))
* **gateway:** PII takes a phone only when its digits stand on their own ([#134](https://github.com/getstratum/stratum/issues/134)) ([c12067d](https://github.com/getstratum/stratum/commit/c12067d745180123f724909a8549c43f8e78061f))
* what the 0.7 tests with real providers showed ([#126](https://github.com/getstratum/stratum/issues/126)) ([7169297](https://github.com/getstratum/stratum/commit/716929772b03d8e6aee040b35f01b6ac277d09cb))

## [0.7.0](https://github.com/getstratum/stratum/compare/v0.6.0...v0.7.0) (2026-11-15)


### Features

* MCP tools for agents through the gateway, as each policy allows (ADR-0016) ([#122](https://github.com/getstratum/stratum/issues/122)) ([93b459e](https://github.com/getstratum/stratum/commit/93b459efbbda2261e2531b4831f1cca39cbd5e6e))


### Bug Fixes

* **gateway:** PII and DLP leave inline images alone ([#121](https://github.com/getstratum/stratum/issues/121)) ([1509a3d](https://github.com/getstratum/stratum/commit/1509a3dd772ddc8025442af020d4f097c173e32a))

## [0.6.0](https://github.com/getstratum/stratum/compare/v0.5.0...v0.6.0) (2026-11-14)


### Features

* a policy's default model, with a fallback through routes and notices ([#120](https://github.com/getstratum/stratum/issues/120)) ([e8de5fd](https://github.com/getstratum/stratum/commit/e8de5fd160919fd96a97eabcd21a8340585d75a4))
* models have a kind, and chat pickers offer chat models ([#118](https://github.com/getstratum/stratum/issues/118)) ([41d5637](https://github.com/getstratum/stratum/commit/41d5637e152e031ff2c59aac121e341c65c103d9))

## [0.5.0](https://github.com/getstratum/stratum/compare/v0.4.0...v0.5.0) (2026-11-13)


### Features

* **console:** applications may let an Auditor read a person's history ([#100](https://github.com/getstratum/stratum/issues/100)) ([35308ca](https://github.com/getstratum/stratum/commit/35308ca27eebe2bb5fe59eb6da4df126706ec7bb))
* **console:** service tokens, the console's API for automation ([#103](https://github.com/getstratum/stratum/issues/103)) ([ba5d2c8](https://github.com/getstratum/stratum/commit/ba5d2c821156105446cc25ede1c8b2e2e871c81c))
* **gateway:** external decision services, asked before each request ([#102](https://github.com/getstratum/stratum/issues/102)) ([37ccc78](https://github.com/getstratum/stratum/commit/37ccc78799a192ad16476b3611d7b6e4af02f48a))
* **gateway:** OpenTelemetry traces over OTLP/HTTP, standard library only ([#104](https://github.com/getstratum/stratum/issues/104)) ([26c6835](https://github.com/getstratum/stratum/commit/26c68352d13e88d41855159d7ef68395011cb290))
* routes, model aliases with fallback across providers (ADR-0015) ([#109](https://github.com/getstratum/stratum/issues/109)) ([68e0f8c](https://github.com/getstratum/stratum/commit/68e0f8c2f956cf09312a3833f19c6d83f9656365))


### Bug Fixes

* **console:** long dialogs scroll, and models without a price say so ([#111](https://github.com/getstratum/stratum/issues/111)) ([61d6da6](https://github.com/getstratum/stratum/commit/61d6da666712b3f2d6aa870d2f24d985663893a5))
* **console:** Next.js 16.4.5 and nodemailer 10.2.1, for their security advisories ([#116](https://github.com/getstratum/stratum/issues/116)) ([570a03c](https://github.com/getstratum/stratum/commit/570a03c1519457e6acf190c319866c88c2ce7651))
* **demo:** running make demo again keeps the policies changed in the console ([#115](https://github.com/getstratum/stratum/issues/115)) ([af91371](https://github.com/getstratum/stratum/commit/af9137180dd05f880aedde9783e8455d21423294))
* findings of the local test plan, in the gateway and the console ([#113](https://github.com/getstratum/stratum/issues/113)) ([d232b63](https://github.com/getstratum/stratum/commit/d232b63d247088ab8301eb4e11fcd0faa6dcc33c))
* **gateway:** Go 1.26.11, for GO-2026-6859 in net/http ([#110](https://github.com/getstratum/stratum/issues/110)) ([d6d056d](https://github.com/getstratum/stratum/commit/d6d056dbc24bd1bb1340f34c409272cc2544492b))
* **gateway:** redaction no longer leaves part of overlapping PII in the text ([#112](https://github.com/getstratum/stratum/issues/112)) ([74f26f8](https://github.com/getstratum/stratum/commit/74f26f82302eab3662cc81926924f66710f1ed43))

## [0.4.0](https://github.com/getstratum/stratum/compare/v0.3.2...v0.4.0) (2026-10-30)


### Features

* **console:** Consumo separates agents from applications acting for people ([#95](https://github.com/getstratum/stratum/issues/95)) ([680ef5c](https://github.com/getstratum/stratum/commit/680ef5c11eab8270a9928b16cacfa413f9a5ca05))
* **console:** sign in with the organization's identity provider (OIDC) ([#98](https://github.com/getstratum/stratum/issues/98)) ([8205d82](https://github.com/getstratum/stratum/commit/8205d823b80c338d6e73544b6b3f904901f89b8b))
* **console:** usage reports for applications, on behalf of a person ([#97](https://github.com/getstratum/stratum/issues/97)) ([4d6dc4e](https://github.com/getstratum/stratum/commit/4d6dc4e0b4ca4d77a81e0803afc97ded87ebb5ee))


### Bug Fixes

* **console:** a public email domain is not an organization's SSO domain ([#99](https://github.com/getstratum/stratum/issues/99)) ([1bbb88c](https://github.com/getstratum/stratum/commit/1bbb88c89d6619eddf30c1f3ea2b69d924b7a722))

## [0.3.2](https://github.com/getstratum/stratum/compare/v0.3.1...v0.3.2) (2026-10-29)


### Bug Fixes

* **chart:** Kubernetes 1.29 or later; say why pods stay pending; test both charts on kind ([#93](https://github.com/getstratum/stratum/issues/93)) ([5919bdf](https://github.com/getstratum/stratum/commit/5919bdfb87e3021f512bc27ef2e9edcc11a14230))

## [0.3.1](https://github.com/getstratum/stratum/compare/v0.3.0...v0.3.1) (2026-10-28)


### Bug Fixes

* **console:** a session the console no longer has goes back to sign-in ([#91](https://github.com/getstratum/stratum/issues/91)) ([1c2c868](https://github.com/getstratum/stratum/commit/1c2c86819551875158747dafab7406d22b7ed422))

## [0.3.0](https://github.com/getstratum/stratum/compare/v0.2.0...v0.3.0) (2026-10-28)


### Features

* **chart:** SLO burn-rate alerting rules for the gateway, tested in CI ([#73](https://github.com/getstratum/stratum/issues/73)) ([cd262ee](https://github.com/getstratum/stratum/commit/cd262eec2c340f146b3a0f233dbdf6b52d71e152))
* **console:** alerts are sent, by email and Slack webhook ([#70](https://github.com/getstratum/stratum/issues/70)) ([c640f51](https://github.com/getstratum/stratum/commit/c640f51c1ba0776cbe9052e70cd921d6ed554d45))
* **console:** sign in to your own applications with the console account ([#80](https://github.com/getstratum/stratum/issues/80)) ([f54be1e](https://github.com/getstratum/stratum/commit/f54be1ea49ec659b5f05c2f15a26507f4ab98576))
* **console:** the estimated environmental impact of each request ([#88](https://github.com/getstratum/stratum/issues/88)) ([8ec6ee6](https://github.com/getstratum/stratum/commit/8ec6ee66a4ae295be6988bb08be9cea9551fe990))
* **deploy/gcp:** people sign in to applications through the console ([#81](https://github.com/getstratum/stratum/issues/81)) ([f435c11](https://github.com/getstratum/stratum/commit/f435c1122a00b7faa6736a2ab7b64f3fa2674d86))
* estimated emissions in the console, Stratum in one command, and the README for 0.3 ([#90](https://github.com/getstratum/stratum/issues/90)) ([f7a29f7](https://github.com/getstratum/stratum/commit/f7a29f7db3e3f30f11c414254cc080ba3bd64eba))
* **gateway:** GenAI semantic-convention metrics on /metrics ([#71](https://github.com/getstratum/stratum/issues/71)) ([8f69c4e](https://github.com/getstratum/stratum/commit/8f69c4ee7b3972da8834a064ec2d6266cb955627))
* **gateway:** GET /v1/models lists what the caller's policy allows ([#78](https://github.com/getstratum/stratum/issues/78)) ([b97d43e](https://github.com/getstratum/stratum/commit/b97d43e5cf13b92b916510eed47b95f965570e98))
* instructions for people, from the team's policy ([#87](https://github.com/getstratum/stratum/issues/87)) ([6fd849b](https://github.com/getstratum/stratum/commit/6fd849b54b68c759c0690595f6f4c09b997d7308))
* keys that act on behalf of people (X-Stratum-User) ([#77](https://github.com/getstratum/stratum/issues/77)) ([adf0241](https://github.com/getstratum/stratum/commit/adf0241239e3610e6831e6680c9f146c1cdffc18))
* limits that cut: quota floor, US$ budgets, max tokens per request ([#68](https://github.com/getstratum/stratum/issues/68)) ([53168d2](https://github.com/getstratum/stratum/commit/53168d2e2cf57931e858277648704984d06f1c0c))
* request labels (X-Stratum-Labels) and Consumo by label ([#79](https://github.com/getstratum/stratum/issues/79)) ([cabf371](https://github.com/getstratum/stratum/commit/cabf3719707b67a588fbd2405aa54cfe92e2ad16))


### Bug Fixes

* **deploy/gcp:** bill enabling the APIs to the project, not to gcloud's client ([#86](https://github.com/getstratum/stratum/issues/86)) ([d3ee371](https://github.com/getstratum/stratum/commit/d3ee371370f368d3ef573d858219501e3626bb7a))
* **deploy/gcp:** enable the APIs one at a time, only the missing ones ([#85](https://github.com/getstratum/stratum/issues/85)) ([f42f9f9](https://github.com/getstratum/stratum/commit/f42f9f98c6914b1d8d9d1e8e2e7afe3fe4561f9b))
* **deploy/gcp:** retry enabling the APIs on a new project ([#84](https://github.com/getstratum/stratum/issues/84)) ([e49f2e5](https://github.com/getstratum/stratum/commit/e49f2e54a04371076e05d39675d0194520ad9c30))
* **gateway:** Go 1.26.10, for GO-2026-6809 in crypto/x509 ([#82](https://github.com/getstratum/stratum/issues/82)) ([b50522e](https://github.com/getstratum/stratum/commit/b50522ebe17205eb875e99f784927f336d85be4a))
* Go 1.26.10 for GO-2026-6809 (go.mod and the images) ([#83](https://github.com/getstratum/stratum/issues/83)) ([e6d40e5](https://github.com/getstratum/stratum/commit/e6d40e5ca389813f5171b3f28e17323b0d89853a))

## [0.2.0](https://github.com/getstratum/stratum/compare/v0.1.1...v0.2.0) (2026-10-20)


### Features

* a daily model catalog feed; orgs turn models off and set prices ([#55](https://github.com/getstratum/stratum/issues/55)) ([a720cc4](https://github.com/getstratum/stratum/commit/a720cc486a126d5442a26b5ba7722486e2422940))
* **console:** 75 more providers from a curated catalog, with search ([#53](https://github.com/getstratum/stratum/issues/53)) ([becd1a8](https://github.com/getstratum/stratum/commit/becd1a8b19958a29fc9ac3b6ea2412dafab6c097))
* **console:** create and delete teams; honest limits; es-UY numbers ([#56](https://github.com/getstratum/stratum/issues/56)) ([73f1e60](https://github.com/getstratum/stratum/commit/73f1e60b1548068ffa837063348bac5d2a07cfb4))
* **deploy:** Helm chart for the control plane, migrations image ([#58](https://github.com/getstratum/stratum/issues/58)) ([029427e](https://github.com/getstratum/stratum/commit/029427e971eb98341ffa823d0ca0a697f69c6fdd))
* **gcp:** the kit installs the control plane with its Helm chart ([#60](https://github.com/getstratum/stratum/issues/60)) ([7c01c14](https://github.com/getstratum/stratum/commit/7c01c14ac82a2deb31f46cc827f24083528c8790))
* **mock-llm:** token usage that follows the request (MOCK_USAGE) ([#62](https://github.com/getstratum/stratum/issues/62)) ([ec488cb](https://github.com/getstratum/stratum/commit/ec488cbc46589f39d4adadfa6da28bf2ddf02367))


### Bug Fixes

* **chart:** charts in the repository name the released version ([#66](https://github.com/getstratum/stratum/issues/66)) ([81c6246](https://github.com/getstratum/stratum/commit/81c6246a36908c80fb1221c7302eb71e00047c6c))
* **chart:** control plane probes tolerate a busy node ([#63](https://github.com/getstratum/stratum/issues/63)) ([67afb09](https://github.com/getstratum/stratum/commit/67afb0937e6f9aadb53f3fcb1aa5cdbf7f414148))
* **control-plane:** stratum-admin starts in the container image ([#57](https://github.com/getstratum/stratum/issues/57)) ([8d23d41](https://github.com/getstratum/stratum/commit/8d23d41339420df5e406fc569e6f7ef05943dacd))
* **migrations:** the image can read its own files ([#61](https://github.com/getstratum/stratum/issues/61)) ([397b823](https://github.com/getstratum/stratum/commit/397b8238c64f09af309cd89b3c63331669ac2242))

## [0.1.1](https://github.com/getstratum/stratum/compare/v0.1.0...v0.1.1) (2026-10-18)


### Bug Fixes

* **release:** publish artifacts when release-please creates a release ([#49](https://github.com/getstratum/stratum/issues/49)) ([d493884](https://github.com/getstratum/stratum/commit/d493884de6c3fc639d5e4792e577acaa62c24dc5))
* **release:** sign the chart with registry credentials ([#52](https://github.com/getstratum/stratum/issues/52)) ([23c196e](https://github.com/getstratum/stratum/commit/23c196e2bf20a943a3d9e68768a342ff0ada8579))

## 0.1.0 (2026-10-18)


### Features

* an agent's fixed model, set in the console, applied by gateways ([#34](https://github.com/getstratum/stratum/issues/34)) ([e93aa3f](https://github.com/getstratum/stratum/commit/e93aa3f66a768c49a51d9203210a13b8614c2741))
* **console:** audit log, request_logs partitions and functional tests ([#29](https://github.com/getstratum/stratum/issues/29)) ([40c5efd](https://github.com/getstratum/stratum/commit/40c5efd39f1f2b1c482ffae593d679d0cebdb0f1))
* **console:** second factor (TOTP), required for Owner and Admin ([#35](https://github.com/getstratum/stratum/issues/35)) ([837c66a](https://github.com/getstratum/stratum/commit/837c66a3441ad090c4f5b10a57e7e26c205e859f))
* **console:** the new console design, Modelos, and Consumo by team, agent, person, model and provider ([#39](https://github.com/getstratum/stratum/issues/39)) ([d4eadd7](https://github.com/getstratum/stratum/commit/d4eadd7806d560a89466ed8f5c633ed6c3655605))
* **control-plane:** agent keys reach gateways; providers and gateways from the console ([#28](https://github.com/getstratum/stratum/issues/28)) ([f79a851](https://github.com/getstratum/stratum/commit/f79a8518e1ba14b19265c3b52e9b3fde8c982840))
* **control-plane:** console access control: roles, sessions, org sco… ([#27](https://github.com/getstratum/stratum/issues/27)) ([90358ee](https://github.com/getstratum/stratum/commit/90358eed9b14ff45fab0ba06e119d9fc42b4ac05))
* **control-plane:** move to Next.js 16 and React 19, fix migrations ([#11](https://github.com/getstratum/stratum/issues/11)) ([1351550](https://github.com/getstratum/stratum/commit/13515500bc45be538e48e0cbad7ec9e8e624384d))
* **deploy:** GCP reference deployment with failure tests ([#16](https://github.com/getstratum/stratum/issues/16)) ([ebbc9b7](https://github.com/getstratum/stratum/commit/ebbc9b7dcba86c8ef12b4ae0c73f1883ebf07807))
* **deploy:** Helm chart for a highly available gateway; HA is open source ([#14](https://github.com/getstratum/stratum/issues/14)) ([0fbacc8](https://github.com/getstratum/stratum/commit/0fbacc8437915b666f9470955eef0dfedb4bc65c))
* **gateway:** retries before the first byte and a breaker per provider ([#36](https://github.com/getstratum/stratum/issues/36)) ([b203742](https://github.com/getstratum/stratum/commit/b203742b787d6482feae7b393b7bf552db215b91))
* gateways report each request's usage to the control plane ([#33](https://github.com/getstratum/stratum/issues/33)) ([83c3a99](https://github.com/getstratum/stratum/commit/83c3a998220c08b8245031ee6ad0d73e35f875d8))
* **gateway:** shared quota counters in Valkey, off the request path ([#13](https://github.com/getstratum/stratum/issues/13)) ([5846df7](https://github.com/getstratum/stratum/commit/5846df7d23aea02fc23c3a025951a3a766d35e5e))
* **gateway:** start during a control plane outage from a snapshot co… ([#19](https://github.com/getstratum/stratum/issues/19)) ([d13050d](https://github.com/getstratum/stratum/commit/d13050dcaf883a916930b4663817eb299aa6fb96))
* initial Stratum open-source repository ([31b427a](https://github.com/getstratum/stratum/commit/31b427a5571a9f48f445fb724dd171b2dcafa8cd))
* Valkey over TLS with a private CA and token auth (ADR-0011) ([#44](https://github.com/getstratum/stratum/issues/44)) ([008c1f5](https://github.com/getstratum/stratum/commit/008c1f5cfe02f4ffa8c3359a451a0972d8006456))


### Bug Fixes

* **ci:** build with Go 1.26 and skip Scorecard on private repos ([#2](https://github.com/getstratum/stratum/issues/2)) ([6f5ae20](https://github.com/getstratum/stratum/commit/6f5ae203595b3f611264f43f8518e388150a64c5))
* **control-plane:** every change that affects a gateway raises the sy… ([#20](https://github.com/getstratum/stratum/issues/20)) ([fd6132f](https://github.com/getstratum/stratum/commit/fd6132f67b952f403f3d26b7db90d2a4891d3157))
* **control-plane:** new installations start empty, without demo data ([#42](https://github.com/getstratum/stratum/issues/42)) ([ed63be3](https://github.com/getstratum/stratum/commit/ed63be3ecf5e53cdd07bd510373ca10d38ce4db4))
* **deploy:** GCP kit fixes from the first real run; attribute test fa… ([#18](https://github.com/getstratum/stratum/issues/18)) ([99da9b3](https://github.com/getstratum/stratum/commit/99da9b3654a0a2306ca3dde09175d371480a9822))
* **deploy:** GCP test harness and deploy fixes from the 2026-10-16 run ([#32](https://github.com/getstratum/stratum/issues/32)) ([04247b8](https://github.com/getstratum/stratum/commit/04247b8952371e554b069a8bcfb53e0bd7824060))
* model aliases in policies and costs; explicit providers and models in policies ([#38](https://github.com/getstratum/stratum/issues/38)) ([e4231cc](https://github.com/getstratum/stratum/commit/e4231cc2b91959bfc4fc800c25e06275633b151c))
