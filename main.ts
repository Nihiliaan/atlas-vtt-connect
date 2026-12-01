import { Notice, Plugin } from 'obsidian';
import './styles/main.scss';
import { OnlineJoinService } from './src/app/online/obsidian/OnlineJoinService';
import { keyPerHost } from './src/app/online/obsidian/keyPerHost';
import { AtlasLink } from './src/connect/atlasLink';
import { ConnectSettingsStore } from './src/connect/settingsStore';
import { KEY_MOVED_NOTICE, registerNewTableKey } from './src/connect/newTableKey';
import { obsidianLocalStore } from './src/app/online/sharing/identity/deviceKeys';
import { UPDATE_ATLAS_TO_SHARE } from './src/connect/connectSharing';
import { ConnectSettingTab } from './src/connect/settingTab';
import { sharingLifetime } from './src/app/online/sharing/sharingLifetime';
import { startConnect } from './src/connect/startConnect';
import { tabletopPainter } from './src/connect/tabletopMinis';
import { dismissOpenDialog } from './src/app/ui/dialogShell';

export default class AtlasVttConnectPlugin extends Plugin {
  /** Connect's own settings; narrows the base class's `settings?: unknown`. */
  declare settings: ConnectSettingsStore;

  /** One key per GM host, kept in local storage: a join after an Atlas or Obsidian reload is recognised by the GM. */
  private readonly playerKeys = keyPerHost(obsidianLocalStore(this.app));
  /** The join service; made in `onload`, so a joined session outlives a binding (an Atlas reload). */
  private joins: OnlineJoinService | null = null;
  /** Whether the bound Atlas can share notes and maps; null while none is bound. */
  private canShare: boolean | null = null;

  async onload(): Promise<void> {
    this.settings = await ConnectSettingsStore.load(this, obsidianLocalStore(this.app), (message) => { new Notice(message); });
    if (this.settings.takeKeyMoved()) new Notice(KEY_MOVED_NOTICE);
    registerNewTableKey(this, this.settings);
    this.addSettingTab(new ConnectSettingTab(this.app, this, this.settings, () => (this.canShare === false ? UPDATE_ATLAS_TO_SHARE : null)));
    // Heard from load on, before Atlas is bound: what the metadata cache parsed, and the vault's renames and deletions.
    const lifetime = sharingLifetime(this);
    // The join service lives with the plugin, not with a binding: an Atlas reload ends the binding, not the joined
    // session — it keeps retrying while Atlas is away, and the next binding picks it up. What ends a session is
    // this plugin unloading (the register below), or the player leaving it.
    const joins = new OnlineJoinService(this.app, this.settings, this.manifest.version, {
      // The Tabletop extension draws the 3D minis, when the player has it.
      minis: tabletopPainter(this.app),
      playerKeyFor: this.playerKeys,
    });
    this.joins = joins;
    this.register(() => joins.dispose());
    new AtlasLink(this, (atlas, api) => startConnect(this, atlas, api, {
      settings: this.settings, migration: this.settings, joins, lifetime, sharing: (available) => { this.canShare = available; },
    })).start();
  }

  /**
   * Obsidian runs this before the `register()` cleanups, which stop the sessions (`AtlasLink`). The second flush
   * runs once those are done, so a setting written during teardown is saved too, not left to the debounce timer.
   */
  onunload(): void {
    // No dialog of Connect's outlives it, its backdrop over the workspace.
    dismissOpenDialog();
    void this.settings.flush();
    queueMicrotask(() => { void this.settings.flush(); });
  }
}
