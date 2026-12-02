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

{{/* Local dependencies are hook resources: they must exist before the migration hook (weight -5). */}}
{{- define "teleward.localHookAnnotations" -}}
helm.sh/hook: pre-install,pre-upgrade
helm.sh/hook-weight: "-10"
helm.sh/hook-delete-policy: before-hook-creation
{{- end -}}
