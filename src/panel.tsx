// The "Kiro API key" panel: enter, replace or remove the key. The key goes to the worker, which
// keeps it in Orca's encrypted secrets; it is never read back or shown.
import {
  atom,
  Button,
  Callout,
  Field,
  Heading,
  Input,
  plugin,
  Row,
  read,
  Stack,
  set,
  Text,
} from 'orca';

import './protocol.ts';

type Status = { saved: boolean; protection: 'os-keyring' | 'unavailable' } | null;

/** What the worker last reported; null until it answers. */
const status = atom<Status>(null);
const draft = atom('');
const busy = atom(false);
const problem = atom('');

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong.';

async function load(): Promise<void> {
  try {
    set(status, await plugin.request('apiKey.status'));
  } catch (error) {
    set(problem, messageOf(error));
  }
}

async function run(action: () => Promise<{ saved: boolean }>): Promise<void> {
  set(busy, true);
  set(problem, '');
  try {
    const { saved } = await action();
    set(draft, '');
    set(status, { saved, protection: read(status)?.protection ?? 'os-keyring' });
  } catch (error) {
    set(problem, messageOf(error));
  } finally {
    set(busy, false);
  }
}

const save = () => run(() => plugin.request('apiKey.save', { key: read(draft) }));
const remove = () => run(() => plugin.request('apiKey.remove'));

export function setup(): void {
  void load();
}

export default function Panel() {
  const current = read(status);
  const working = read(busy);
  const error = read(problem);
  const typed = read(draft).trim();

  return (
    <Stack gap="md">
      <Heading level={2}>Kiro API key</Heading>
      <Text muted size="xs">
        Orca may not pass KIRO_API_KEY to plugins. Save the key here and the plugin hands it to
        kiro-cli. It is stored encrypted and never shown again.
      </Text>
      <Text weight="medium">
        {current === null ? 'Checking…' : current.saved ? 'Key saved' : 'No key'}
      </Text>
      {current?.protection === 'unavailable' ? (
        <Callout tone="warning" title="No secure storage">
          Orca has no OS key store here, so the key cannot be saved.
        </Callout>
      ) : null}
      <Field label="API key">
        <Input
          label="API key"
          labelHidden
          type="password"
          value={read(draft)}
          placeholder={current?.saved ? 'Paste a new key to replace it' : 'Paste your key'}
          disabled={working}
          onChange={(value) => set(draft, value)}
          onSubmit={() => (typed ? save() : undefined)}
        />
      </Field>
      <Row gap="xs">
        <Button tone="accent" disabled={working || !typed} onPress={save}>
          Save
        </Button>
        <Button variant="outline" disabled={working || !current?.saved} onPress={remove}>
          Remove
        </Button>
      </Row>
      {error ? <Callout tone="danger">{error}</Callout> : null}
    </Stack>
  );
}
