'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@arcaai/ui/components/shadcn/alert';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@arcaai/ui/components/shadcn/field';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import {
  ENGINE_MODES,
  ENGINE_SLUG_PATTERN,
  ENGINE_TYPES,
  engineErrorCode,
  useRegisterInferenceEngine,
  type EngineTask,
  type RegisterInferenceEngineBody,
} from '@/shared/ai-platform/inference-engines';
import { TasksAndFormats } from './engine-fields';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_HINT = 'Use 2-63 lowercase letters, digits or hyphens, starting with a letter or digit.';

type Errors = Partial<Record<'slug' | 'baseUrl' | 'connectionId' | 'tasks', string>>;

function RegisterForm({ onClose }: { onClose: () => void }) {
  const register = useRegisterInferenceEngine();
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [engineType, setEngineType] = useState<string>('ollama');
  const [mode, setMode] = useState<string>('external');
  const [tasks, setTasks] = useState<string[]>([]);
  const [formats, setFormats] = useState<string[]>([]);
  const [source, setSource] = useState<'new' | 'link'>('new');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const next: Errors = {};
    if (!ENGINE_SLUG_PATTERN.test(slug)) next.slug = SLUG_HINT;
    if (tasks.length === 0) next.tasks = 'Choose at least one task the engine serves.';
    if (source === 'new' && baseUrl.trim() === '') next.baseUrl = 'Enter the engine’s base URL.';
    if (source === 'link' && !UUID.test(connectionId.trim())) next.connectionId = 'Enter the id (UUID) of an existing self-hosted connection.';
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length > 0) return;

    const body: RegisterInferenceEngineBody = {
      slug,
      ...(name.trim() ? { name: name.trim() } : {}),
      engineType,
      mode,
      servedTasks: tasks,
      acceptedFormats: formats,
      ...(source === 'new'
        ? { connection: { service: tasks[0] as EngineTask, baseUrl: baseUrl.trim(), ...(apiKey ? { apiKey } : {}) } }
        : { connectionId: connectionId.trim() }),
    };
    register.mutate(body, {
      onSuccess: () => {
        toast.success(`Engine ${slug} registered`);
        onClose();
      },
      onError: (error) => {
        const code = engineErrorCode(error);
        if (code === 'ENGINE_SLUG_TAKEN') setErrors({ slug: 'An engine with this slug already exists. Choose another slug.' });
        else if (code === 'ENGINE_CONNECTION_TAKEN') setErrors({ connectionId: 'Another engine already owns this connection.' });
        else if (code === 'ENGINE_CONNECTION_NOT_FOUND') setErrors({ connectionId: 'No self-hosted connection has this id.' });
        else setFormError(error instanceof GatewayError ? error.message : 'Could not register the engine. Try again.');
      },
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <FieldGroup>
        <Field data-invalid={errors.slug ? true : undefined}>
          <FieldLabel htmlFor="engine-slug">Slug</FieldLabel>
          <Input id="engine-slug" value={slug} onChange={(e) => setSlug(e.target.value)} aria-invalid={errors.slug ? true : undefined} className="font-mono" />
          {errors.slug ? <FieldError>{errors.slug}</FieldError> : <FieldDescription>{SLUG_HINT} It cannot be changed later.</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="engine-name">Name</FieldLabel>
          <Input id="engine-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={255} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="engine-type">Engine type</FieldLabel>
            <NativeSelect id="engine-type" value={engineType} onChange={(e) => setEngineType(e.target.value)}>
              {ENGINE_TYPES.map((type) => (
                <NativeSelectOption key={type} value={type}>
                  {type}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="engine-mode">Mode</FieldLabel>
            <NativeSelect id="engine-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              {ENGINE_MODES.map((entry) => (
                <NativeSelectOption key={entry} value={entry}>
                  {entry}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>Placed: HOPE deploys it. External: an endpoint HOPE does not deploy.</FieldDescription>
          </Field>
        </div>
        <TasksAndFormats tasks={tasks} formats={formats} onTasks={setTasks} onFormats={setFormats} tasksError={errors.tasks} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Connection</legend>
          <div role="radiogroup" aria-label="Connection source" className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="engine-source" checked={source === 'new'} onChange={() => setSource('new')} />
              Create a new endpoint
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="engine-source" checked={source === 'link'} onChange={() => setSource('link')} />
              Link an existing connection
            </label>
          </div>
        </fieldset>
        {source === 'new' ? (
          <>
            <Field data-invalid={errors.baseUrl ? true : undefined}>
              <FieldLabel htmlFor="engine-base-url">Base URL</FieldLabel>
              <Input id="engine-base-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://host.example/v1" aria-invalid={errors.baseUrl ? true : undefined} />
              {errors.baseUrl ? <FieldError>{errors.baseUrl}</FieldError> : <FieldDescription>OpenAI-compatible base URL of the engine.</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor="engine-api-key">API key (optional)</FieldLabel>
              <Input id="engine-api-key" type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
            </Field>
          </>
        ) : (
          <Field data-invalid={errors.connectionId ? true : undefined}>
            <FieldLabel htmlFor="engine-connection-id">Connection ID</FieldLabel>
            <Input id="engine-connection-id" value={connectionId} onChange={(e) => setConnectionId(e.target.value)} className="font-mono" aria-invalid={errors.connectionId ? true : undefined} />
            {errors.connectionId ? <FieldError>{errors.connectionId}</FieldError> : <FieldDescription>A platform self-hosted connection that no other engine owns.</FieldDescription>}
          </Field>
        )}
      </FieldGroup>
      {formError ? (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={register.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={register.isPending}>
          {register.isPending ? (
            <>
              <Spinner /> Registering…
            </>
          ) : (
            'Register'
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** TASK-1188 F3 — `POST admin/inference-engines`. The form remounts on each open, so it starts blank. */
export function RegisterEngineDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Register engine</DialogTitle>
          <DialogDescription>Add an inference engine. Registering it also creates the platform connection it owns, or links an existing one.</DialogDescription>
        </DialogHeader>
        <RegisterForm onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
