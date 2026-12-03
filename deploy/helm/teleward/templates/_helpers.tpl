{{/* Names are stable so the Gateway routes can refer to them without templating in every file. */}}
{{- define "teleward.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "teleward.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (include "teleward.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "teleward.labels" -}}
app.kubernetes.io/name: {{ include "teleward.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{- end -}}

{{- define "teleward.selectorLabels" -}}
app.kubernetes.io/name: {{ include "teleward.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "teleward.serviceAccountName" -}}
{{- printf "%s" (include "teleward.fullname" .) -}}
{{- end -}}

{{/* Every application pod runs as the same non-root uid as the image USER. */}}
{{- define "teleward.podSecurityContext" -}}
runAsNonRoot: true
runAsUser: 1001
runAsGroup: 1001
fsGroup: 1001
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "teleward.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop:
    - ALL
{{- end -}}

{{/* Secret references never embed a value; the local profile creates the Secret it names. */}}
{{- define "teleward.databaseUrlEnv" -}}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secretRefs.databaseUrl.name }}
      key: {{ .Values.secretRefs.databaseUrl.key }}
{{- end -}}

{{- define "teleward.ingestTokenEnv" -}}
- name: MEDIA_INGEST_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secretRefs.mediaIngestToken.name }}
      key: {{ .Values.secretRefs.mediaIngestToken.key }}
{{- end -}}

{{/*
Local dependencies are pre-install hooks: the migration Job (weight -5) is also a pre-install hook and
Helm creates normal resources only after every pre-install hook has finished, so the database must be a
hook too. They are not re-run on upgrade, which keeps PostgreSQL and floci alive across `helm upgrade`.
Helm does not delete hook resources on uninstall; runbook §6 removes them explicitly.
*/}}
{{- define "teleward.localHookAnnotations" -}}
helm.sh/hook: pre-install
helm.sh/hook-weight: "-10"
helm.sh/hook-delete-policy: before-hook-creation
{{- end -}}

{{/* HSTS belongs only on the HTTPS routes; the local profile has no TLS listener. */}}
{{- define "teleward.hstsFilter" -}}
{{- if .Values.gateway.tls.enabled }}
filters:
  - type: ResponseHeaderModifier
    responseHeaderModifier:
      add:
        - name: Strict-Transport-Security
          value: "max-age=31536000; includeSubDomains"
{{- end }}
{{- end -}}

{{/*
NetworkPolicy peers. The Envoy proxy pod lives in the Envoy Gateway namespace, so the namespace and pod
selectors sit in ONE `from` item (AND): two items would admit either. The owning-gateway labels pin the
proxy to this Gateway and release namespace.
*/}}
{{- define "teleward.gatewayPeer" -}}
- namespaceSelector:
    matchLabels:
      kubernetes.io/metadata.name: {{ .Values.networkPolicy.gatewayNamespace }}
  podSelector:
    matchLabels:
      gateway.envoyproxy.io/owning-gateway-name: teleward
      gateway.envoyproxy.io/owning-gateway-namespace: {{ .Release.Namespace }}
{{- end -}}

{{/* A pod of this release by component (same namespace, so no namespaceSelector). */}}
{{- define "teleward.componentPeer" -}}
- podSelector:
    matchLabels:
      app.kubernetes.io/component: {{ . }}
{{- end -}}
