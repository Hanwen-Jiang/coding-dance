{{- define "step.name" -}}
{{ printf "%s-step-ai" .Release.Name | trunc 42 | trimSuffix "-" }}
{{- end -}}
{{- define "step.labels" -}}
app.kubernetes.io/name: step-ai
app.kubernetes.io/instance: {{ .Release.Name | quote }}
{{- end -}}
{{- define "step.security" -}}
automountServiceAccountToken: false
securityContext:
  runAsNonRoot: true
  runAsUser: 10001
  runAsGroup: 10001
  fsGroup: 10001
  seccompProfile:
    type: RuntimeDefault
{{- end -}}
{{- define "step.container" -}}
image: {{ printf "%s:%s" .Values.image.repository .Values.image.tag | quote }}
imagePullPolicy: {{ .Values.image.pullPolicy }}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities:
    drop: ["ALL"]
resources:
  {{- toYaml .Values.resources | nindent 2 }}
{{- end -}}
{{- define "step.database" -}}
- name: STEP_DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.runtimeSecret | quote }}
      key: STEP_DATABASE_URL
{{- end -}}
