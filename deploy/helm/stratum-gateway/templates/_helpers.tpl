{{- define "stratum-gateway.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "stratum-gateway.fullname" -}}
{{- if contains .Chart.Name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "stratum-gateway.selectorLabels" -}}
app.kubernetes.io/name: {{ include "stratum-gateway.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "stratum-gateway.commonLabels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{ include "stratum-gateway.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/part-of: stratum
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "stratum-gateway.labels" -}}
{{ include "stratum-gateway.commonLabels" . }}
app.kubernetes.io/component: data-plane
{{- end -}}

{{- define "stratum-gateway.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "stratum-gateway.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{- define "stratum-gateway.image" -}}
{{- $tag := default .Chart.AppVersion .Values.image.tag -}}
{{- if .Values.image.digest -}}
{{- printf "%s@%s" .Values.image.repository .Values.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.image.repository $tag -}}
{{- end -}}
{{- end -}}

{{/* Validate values that the gateway would otherwise reject at startup. */}}
{{- define "stratum-gateway.validate" -}}
{{- if eq .Values.mode "controlPlane" -}}
{{- if not .Values.controlPlane.url -}}
{{- fail "controlPlane.url is required when mode=controlPlane" -}}
{{- end -}}
{{- if not .Values.existingSecret -}}
{{- fail "existingSecret is required when mode=controlPlane (STRATUM_SYNC_TOKEN, STRATUM_INSTANCE_ID, STRATUM_SNAPSHOT_KEY)" -}}
{{- end -}}
{{- else if eq .Values.mode "static" -}}
{{- if and (not .Values.static.config) (not .Values.static.existingConfigMap) -}}
{{- fail "static.config or static.existingConfigMap is required when mode=static" -}}
{{- end -}}
{{- else -}}
{{- fail "mode must be controlPlane or static" -}}
{{- end -}}
{{- if not (has .Values.quota.failMode (list "open" "closed")) -}}
{{- fail "quota.failMode must be open or closed" -}}
{{- end -}}
{{- if and .Values.quota.valkey.url (not (regexMatch "^(redis|rediss|valkey|valkeys)://" .Values.quota.valkey.url)) -}}
{{- fail "quota.valkey.url must start with redis://, rediss://, valkey:// or valkeys://" -}}
{{- end -}}
{{- if not (regexMatch "^([0-9]+(\\.[0-9]+)?(ms|s|m|h))+$" (toString .Values.snapshot.bootstrapTimeout)) -}}
{{- fail "snapshot.bootstrapTimeout must be a duration such as 10s" -}}
{{- end -}}
{{- if and (lt (int .Values.replicaCount) 2) (not .Values.allowSingleReplica) -}}
{{- fail "replicaCount must be at least 2 for a highly available deployment (3 recommended); allowSingleReplica: true for a demo" -}}
{{- end -}}
{{- $cpu := (.Values.resources.requests).cpu -}}
{{- if and $cpu .Values.minCpu (not .Values.allowSingleReplica) -}}
{{- if lt (int (include "stratum-gateway.millicores" $cpu)) (int (include "stratum-gateway.millicores" .Values.minCpu)) -}}
{{- fail (printf "resources.requests.cpu (%v) is under minCpu (%v): the gateway's own time would not stay under its target (gateway/bench); allowSingleReplica: true for a demo" $cpu .Values.minCpu) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "stratum-gateway.configMapName" -}}
{{- default (printf "%s-config" (include "stratum-gateway.fullname" .)) .Values.static.existingConfigMap -}}
{{- end -}}

{{/* The pod's user, group and fsGroup: fixed, unless the platform assigns them (global.openshift). */}}
{{- define "stratum-gateway.podIdentity" -}}
{{- if not (.Values.global | default dict).openshift -}}
runAsUser: 65532
runAsGroup: 65532
fsGroup: 65532
{{- end -}}
{{- end -}}

{{/* A CPU quantity in millicores: "250m" is 250, "0.5" and "1" are 500 and 1000. */}}
{{- define "stratum-gateway.millicores" -}}
{{- $c := toString . -}}
{{- if hasSuffix "m" $c -}}
{{- trimSuffix "m" $c -}}
{{- else -}}
{{- mulf (float64 $c) 1000 | int -}}
{{- end -}}
{{- end -}}
