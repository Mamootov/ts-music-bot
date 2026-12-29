<template>
  <div class="settings-page">
    <div class="page-head">
      <div>
        <h1 class="page-title">Settings</h1>
        <p class="page-sub">Manage bots, audio sources, proxy routing, access, and appearance.</p>
      </div>
      <button
        v-if="session.currentUser.value"
        type="button"
        class="btn btn-sm btn-secondary mobile-signout-btn"
        @click="onSignOut"
      >
        <Icon :icon="session.isGuest.value ? 'mdi:login' : 'mdi:logout'" />
        {{ session.isGuest.value ? 'Sign in' : 'Sign out' }}
      </button>
    </div>

    <div class="settings-wrap">
      <!-- Sticky 5-Category Left Nav -->
      <nav class="settings-nav" aria-label="Settings categories">
        <button
          v-for="cat in visibleCategories"
          :key="cat.id"
          type="button"
          class="s-nav-btn"
          :class="{ active: activeCategory === cat.id }"
          :aria-current="activeCategory === cat.id ? 'page' : undefined"
          @click="selectCategory(cat.id)"
        >
          <Icon :icon="cat.icon" class="s-nav-ico" aria-hidden="true" />
          <span>{{ cat.title }}</span>
        </button>
      </nav>

      <!-- Active Category Content -->
      <div ref="contentTop" class="settings-stack" tabindex="-1">
        <!-- ===================== 1. BOTS ===================== -->
        <template v-if="activeCategory === 'bots' && can('bot.manage')">
          <div v-if="store.bots.length === 0" class="empty-state">
            No bot instances configured yet. Create your first TeamSpeak bot below.
          </div>

          <section v-for="bot in store.bots" :key="bot.id" class="s-card">
            <div class="s-card-head">
              <div class="bot-head-left">
                <h2 class="s-card-title"><bdi>{{ bot.name }}</bdi></h2>
                <p class="s-card-desc">
                  <template v-if="bot.channelName">#{{ bot.channelName }}</template>
                  <template v-else>{{ bot.connected ? 'Connected to TeamSpeak' : 'Disconnected' }}</template>
                  <template v-if="bot.currentSong"> · <bdi>{{ bot.currentSong.name }}</bdi></template>
                </p>
              </div>
              <div class="bot-head-right">
                <span class="status-pill" :class="botPillClass(bot)">
                  <span class="status-dot" :class="botDotClass(bot)" />
                  {{ botStatusText(bot) }}
                </span>
                <button
                  type="button"
                  class="btn btn-sm btn-secondary"
                  @click="toggleBot(bot.id, bot.connected)"
                >
                  {{ bot.connected ? 'Disconnect' : 'Connect' }}
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  title="Edit connection & allow-list"
                  aria-label="Edit bot"
                  @click="openEditBot(bot)"
                >
                  <Icon icon="mdi:pencil-outline" />
                </button>
                <button
                  type="button"
                  class="icon-btn danger-ico"
                  title="Delete bot"
                  aria-label="Delete bot"
                  @click="deleteBot(bot.id, bot.name)"
                >
                  <Icon icon="mdi:delete-outline" />
                </button>
              </div>
            </div>

            <!-- TeamSpeak Presence Disclosure -->
            <details class="s-disclosure" @toggle="onProfileDisclosureToggle(bot.id, $event)">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                TeamSpeak presence &amp; avatar
              </summary>
              <div class="disclosure-body">
                <div v-if="profileLoadError[bot.id]" class="feedback-line warn">
                  {{ profileLoadError[bot.id] }}
                  <button type="button" class="text-link" @click="loadProfileConfig(bot.id)">Retry</button>
                </div>
                <div v-else-if="!profileConfigs[bot.id]" class="field-hint">Loading presence settings...</div>
                <template v-else>
                  <div v-for="t in PROFILE_TOGGLES" :key="t.key" class="toggle-row">
                    <div>
                      <div class="toggle-title">
                        {{ t.label }}
                        <span v-if="t.warning" class="warn-chip">{{ t.warning }}</span>
                      </div>
                      <div class="toggle-desc">{{ t.hint }}</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      class="switch"
                      :class="{ on: profileConfigs[bot.id][t.key] }"
                      :aria-checked="profileConfigs[bot.id][t.key]"
                      @click="updateProfile(bot.id, t.key, !profileConfigs[bot.id][t.key])"
                    />
                  </div>
                  <hr class="s-divider" />
                  <div class="field-row">
                    <div class="field-label">Custom fallback avatar</div>
                    <p class="field-hint">Restored whenever playback stops, regardless of cover sync.</p>
                    <CustomAvatarRow :bot-id="bot.id" />
                  </div>
                </template>
              </div>
            </details>

            <!-- Room Playback & Diagnostics Disclosure -->
            <div class="room-disclosure-wrap">
              <RoomControls :bot-id="bot.id" :name="bot.name" />
            </div>
          </section>

          <!-- Add New Bot Disclosure Card -->
          <details class="s-card add-bot-card" :open="store.bots.length === 0">
            <summary class="add-bot-summary">
              <span class="add-bot-summary-left">
                <Icon icon="mdi:plus-circle-outline" class="add-bot-ico" />
                <span>Add bot instance</span>
              </span>
              <Icon icon="mdi:chevron-down" class="chev" />
            </summary>

            <div class="disclosure-body">
              <div class="s-grid-2">
                <div class="field-row">
                  <label class="field-label" for="new-bot-name">Display name</label>
                  <input id="new-bot-name" v-model="newBotName" class="text-input" placeholder="Main Music Bot" />
                </div>
                <div class="field-row">
                  <label class="field-label" for="new-bot-nickname">TeamSpeak nickname</label>
                  <input id="new-bot-nickname" v-model="newBotNickname" class="text-input" placeholder="MusicBot" />
                </div>
              </div>

              <div class="s-grid-3">
                <div class="field-row">
                  <label class="field-label" for="new-bot-protocol">Protocol</label>
                  <select id="new-bot-protocol" v-model="newBotProtocol" class="select-input">
                    <option value="">Auto</option>
                    <option value="ts3">TS3</option>
                    <option value="ts6">TS6</option>
                  </select>
                </div>
                <div class="field-row">
                  <label class="field-label" for="new-bot-server">Server address</label>
                  <input id="new-bot-server" v-model="newBotServer" class="text-input" placeholder="ts.example.com" />
                </div>
                <div class="field-row">
                  <label class="field-label" for="new-bot-port">Port</label>
                  <input id="new-bot-port" v-model.number="newBotPort" type="number" min="1" max="65535" class="text-input mono" placeholder="9987" />
                </div>
              </div>

              <div class="s-grid-2">
                <div class="field-row">
                  <label class="field-label" for="new-bot-channel">Default channel name (optional)</label>
                  <input id="new-bot-channel" v-model="newBotChannel" :disabled="!!newBotChannelId" class="text-input" placeholder="Music" />
                </div>
                <div class="field-row">
                  <label class="field-label" for="new-bot-channel-password">Channel password (optional)</label>
                  <input id="new-bot-channel-password" v-model="newBotChannelPassword" type="password" class="text-input" placeholder="Leave blank if open" />
                </div>
              </div>

              <details class="s-disclosure">
                <summary>
                  <Icon icon="mdi:chevron-down" class="chev" />
                  Advanced connection, poke allow-list &amp; avatar
                </summary>
                <div class="disclosure-body">
                  <div class="s-grid-2">
                    <div class="field-row">
                      <label class="field-label" for="new-bot-channel-id">Default channel ID (alternative)</label>
                      <input id="new-bot-channel-id" v-model="newBotChannelId" :disabled="!!newBotChannel" class="text-input mono" placeholder="e.g. 12" />
                    </div>
                    <div class="field-row">
                      <label class="field-label" for="new-bot-password">Server password (optional)</label>
                      <input id="new-bot-password" v-model="newBotServerPassword" type="password" class="text-input" />
                    </div>
                    <div class="field-row">
                      <label class="field-label" for="new-bot-ts6key">TS6 Query API key (optional)</label>
                      <input id="new-bot-ts6key" v-model="newBotTs6ApiKey" type="password" class="text-input" />
                    </div>
                    <div class="field-row">
                      <label class="field-label" for="new-bot-allowed-groups">Allowed server groups (poke)</label>
                      <input id="new-bot-allowed-groups" v-model="newBotAllowedGroupsText" class="text-input" placeholder="e.g. 6, 12" />
                    </div>
                  </div>
                  <div class="field-row">
                    <label class="field-label" for="new-bot-allowed-users">Allowed client UIDs (poke)</label>
                    <input id="new-bot-allowed-users" v-model="newBotAllowedUsersText" class="text-input" placeholder="Comma-separated TeamSpeak UIDs" />
                    <p class="field-hint">Poke commands fail closed when both groups and users are empty.</p>
                  </div>
                  <div class="field-row">
                    <div class="field-label">Custom avatar (optional)</div>
                    <AvatarUpload v-model="newBotAvatar" />
                  </div>
                </div>
              </details>

              <p v-if="createBotError" class="feedback-line warn" role="alert">{{ createBotError }}</p>
              <div class="card-foot-actions">
                <button type="button" class="btn btn-accent" @click="createBot">Create bot</button>
              </div>
            </div>
          </details>
        </template>

        <!-- ===================== 2. MUSIC & AUDIO ===================== -->
        <template v-if="activeCategory === 'music' && (can('bot.manage') || can('platform.auth') || can('quality'))">
          <!-- Audio Sources -->
          <section v-if="can('bot.manage')" class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">Audio sources</h2>
                <p class="s-card-desc">Choose which playback providers are available across chat and WebUI.</p>
              </div>
            </div>

            <div class="toggle-list">
              <div v-for="src in FREE_SOURCES" :key="src.id" class="toggle-row">
                <div>
                  <div class="toggle-title with-dot">
                    <span class="source-dot" :class="`src-${src.id}`" />
                    <span>{{ src.label }}</span>
                  </div>
                  <div class="toggle-desc">{{ src.desc }}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  class="switch"
                  :class="{ on: enabledProviders.includes(src.id) }"
                  :aria-checked="enabledProviders.includes(src.id)"
                  :disabled="!enabledProvidersLoaded || freeSourcesSaving"
                  @click="toggleFreeSource(src.id, !enabledProviders.includes(src.id))"
                />
              </div>

              <div class="toggle-row">
                <div>
                  <div class="toggle-title with-dot">
                    <span class="source-dot src-local" />
                    <span>Local audio uploads</span>
                  </div>
                  <div class="toggle-desc">Upload MP3, FLAC, WAV, Opus, and video containers directly from your browser.</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  class="switch"
                  :class="{ on: localAudioEnabled }"
                  :aria-checked="localAudioEnabled"
                  :disabled="savedLocalAudio === null || localAudioSaving"
                  @click="toggleLocalAudio"
                />
              </div>

              <div class="toggle-row bridge-row">
                <div>
                  <div class="toggle-title with-dot">
                    <span class="source-dot src-spotify" />
                    <span>Spotify link bridge</span>
                  </div>
                  <div class="toggle-desc">Spotify track, album, and playlist URLs resolve automatically via YouTube / SoundCloud — no API key needed.</div>
                </div>
                <span class="status-pill ok">Automatic</span>
              </div>
            </div>

            <p v-if="localAudioError" class="feedback-line warn" role="alert">{{ localAudioError }}</p>
            <p v-if="freeSourcesMessage" class="feedback-line ok" role="status">{{ freeSourcesMessage }}</p>

            <hr class="s-divider" />

            <div class="inline-field">
              <div>
                <div class="toggle-title">Default search source</div>
                <div class="toggle-desc">Used when no platform flag is passed to <code>!play</code>.</div>
              </div>
              <div class="inline-controls">
                <select v-model="defaultPlatformForm" class="select-input compact-select">
                  <option value="">Auto (priority order)</option>
                  <option v-for="opt in defaultSourceOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
                <button type="button" class="btn btn-sm btn-secondary" :disabled="defaultSourceSaving" @click="saveDefaultSource">
                  {{ defaultSourceSaving ? 'Saving...' : 'Save' }}
                </button>
              </div>
            </div>
            <p v-if="defaultSourceMessage" class="feedback-line" :class="defaultSourceMessageTone">{{ defaultSourceMessage }}</p>
          </section>

          <!-- Playback Defaults -->
          <section v-if="can('bot.manage')" class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">Playback defaults</h2>
                <p class="s-card-desc">Channel awareness, voice ducking, and queue behavior.</p>
              </div>
            </div>

            <div class="toggle-list">
              <div class="toggle-row">
                <div>
                  <div class="toggle-title">Auto-pause when channel is empty</div>
                  <div class="toggle-desc">Pause when no listeners remain and resume automatically when someone joins.</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  class="switch"
                  :class="{ on: autoPauseOnEmpty }"
                  :aria-checked="autoPauseOnEmpty"
                  @click="toggleAutoPause"
                />
              </div>

              <div class="toggle-row">
                <div>
                  <div class="toggle-title">Voice ducking</div>
                  <div class="toggle-desc">Lower music volume while another TeamSpeak client is speaking.</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  class="switch"
                  :class="{ on: voiceDuckingEnabled }"
                  :aria-checked="voiceDuckingEnabled"
                  :disabled="voiceDuckingControlsDisabled"
                  @click="toggleVoiceDucking"
                />
              </div>

              <div v-if="voiceDuckingEnabled" class="ducking-panel">
                <div class="field-label">
                  Ducked volume level
                  <span class="mono">{{ voiceDuckingVolumePercent }}%</span>
                </div>
                <div class="ducking-row">
                  <input
                    v-model.number="voiceDuckingVolumePercent"
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    class="duck-range"
                    :disabled="voiceDuckingControlsDisabled"
                    aria-label="Ducked volume percentage"
                  />
                  <input
                    v-model.number="voiceDuckingVolumePercent"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    class="text-input mono compact-num"
                    :disabled="voiceDuckingControlsDisabled"
                    aria-label="Ducked volume percentage"
                    @blur="normalizeVoiceDuckingVolume"
                  />
                  <button
                    type="button"
                    class="btn btn-sm btn-secondary"
                    :disabled="voiceDuckingControlsDisabled"
                    @click="saveVoiceDucking"
                  >
                    {{ voiceDuckingSaving ? 'Saving...' : 'Save' }}
                  </button>
                </div>
                <p v-if="voiceDuckingMessage" class="feedback-line" :class="voiceDuckingMessageTone" role="status">
                  {{ voiceDuckingMessage }}
                </p>
              </div>

              <div class="toggle-row">
                <div>
                  <div class="toggle-title">Saved queues &amp; restart restore</div>
                  <div class="toggle-desc">Enable saving/loading playlists via WebUI and chat (<code>!save</code> / <code>!load</code>).</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  class="switch"
                  :class="{ on: savedQueuesEnabled }"
                  :aria-checked="savedQueuesEnabled"
                  @click="toggleSavedQueues"
                />
              </div>

              <div class="toggle-row">
                <div>
                  <div class="toggle-title">Keep queue on single-track play</div>
                  <div class="toggle-desc">Insert single-track plays after the current song instead of clearing the queue.</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  class="switch"
                  :class="{ on: playKeepsQueue }"
                  :aria-checked="playKeepsQueue"
                  @click="togglePlayKeepsQueue"
                />
              </div>
            </div>

            <details class="s-disclosure">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                Idle disconnect timeout
              </summary>
              <div class="disclosure-body">
                <div class="inline-field">
                  <div>
                    <div class="toggle-title">Disconnect after inactivity</div>
                    <div class="toggle-desc">Minutes with zero listeners before disconnecting (0 = stay connected).</div>
                  </div>
                  <div class="inline-controls">
                    <input v-model.number="idleTimeout" type="number" min="0" class="text-input mono compact-num" />
                    <span class="field-hint">min</span>
                    <button type="button" class="btn btn-sm btn-secondary" @click="saveIdleTimeout">Save</button>
                  </div>
                </div>
              </div>
            </details>
          </section>

          <!-- Self-Hosted Media Libraries (Jellyfin / Subsonic) & Stream Quality -->
          <section class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">Self-hosted libraries</h2>
                <p class="s-card-desc">Optional Jellyfin and Subsonic / Navidrome servers and transcode quality.</p>
              </div>
            </div>

            <!-- Jellyfin Disclosure -->
            <details v-if="can('platform.auth') || can('bot.manage')" class="s-disclosure">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                <span class="source-dot src-jellyfin" />
                <span>Jellyfin</span>
                <span class="summary-status">
                  {{ enabledProviders.includes('jellyfin') ? (jellyfinAuth.loggedIn ? `Connected (${jellyfinAuth.nickname})` : 'Enabled') : 'Off' }}
                </span>
              </summary>
              <div class="disclosure-body">
                <div class="toggle-row">
                  <div>
                    <div class="toggle-title">Enable Jellyfin source</div>
                    <div class="toggle-desc">Adds Jellyfin to search, Deck, and <code>!play -j</code>.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    class="switch"
                    :class="{ on: jellyfinEnabledForm }"
                    :aria-checked="jellyfinEnabledForm"
                    @click="jellyfinEnabledForm = !jellyfinEnabledForm"
                  />
                </div>
                <div class="field-row">
                  <label class="field-label">Server URL</label>
                  <input v-model="jellyfinForm.serverUrl" class="text-input" placeholder="https://jellyfin.example.com" />
                </div>
                <div class="inline-field">
                  <span class="field-label">Auth mode</span>
                  <div class="seg-inline">
                    <button type="button" class="seg-btn" :class="{ active: jellyfinForm.authMode === 'userpass' }" @click="jellyfinForm.authMode = 'userpass'">Password</button>
                    <button type="button" class="seg-btn" :class="{ active: jellyfinForm.authMode === 'apikey' }" @click="jellyfinForm.authMode = 'apikey'">API key</button>
                  </div>
                </div>
                <div v-if="jellyfinForm.authMode === 'userpass'" class="s-grid-2">
                  <div class="field-row">
                    <label class="field-label">Username</label>
                    <input v-model="jellyfinForm.username" class="text-input" autocomplete="off" />
                  </div>
                  <div class="field-row">
                    <label class="field-label">
                      Password
                      <span class="secret-tag" :class="{ set: jellyfinHasPassword }">{{ jellyfinHasPassword ? 'Set' : 'Not set' }}</span>
                    </label>
                    <input v-model="jellyfinForm.password" type="password" class="text-input" placeholder="Leave blank to keep saved" />
                  </div>
                </div>
                <div v-else class="s-grid-2">
                  <div class="field-row">
                    <label class="field-label">
                      API key
                      <span class="secret-tag" :class="{ set: jellyfinHasApiKey }">{{ jellyfinHasApiKey ? 'Set' : 'Not set' }}</span>
                    </label>
                    <input v-model="jellyfinForm.apiKey" type="password" class="text-input" placeholder="Leave blank to keep saved" />
                  </div>
                  <div class="field-row">
                    <label class="field-label">User ID</label>
                    <input v-model="jellyfinForm.userId" class="text-input" autocomplete="off" />
                  </div>
                </div>
                <div class="card-foot-actions">
                  <button type="button" class="btn btn-sm btn-secondary" :disabled="jellyfinTesting" @click="testJellyfin">
                    {{ jellyfinTesting ? 'Testing...' : 'Test connection' }}
                  </button>
                  <button type="button" class="btn btn-sm btn-accent" :disabled="jellyfinSaving" @click="saveJellyfin">
                    {{ jellyfinSaving ? 'Saving...' : 'Save Jellyfin' }}
                  </button>
                </div>
                <p v-if="jellyfinMessage" class="feedback-line" :class="jellyfinMessageTone">{{ jellyfinMessage }}</p>

                <template v-if="can('quality') && enabledProviders.includes('jellyfin')">
                  <hr class="s-divider" />
                  <div class="field-row">
                    <div class="field-label">Jellyfin stream quality</div>
                    <div class="quality-pills">
                      <button
                        v-for="q in jellyfinQualityLevels"
                        :key="q.value"
                        type="button"
                        class="q-pill"
                        :class="{ active: jellyfinQuality === q.value }"
                        @click="setJellyfinQuality(q.value)"
                      >
                        <strong>{{ q.label }}</strong>
                        <span>{{ q.desc }}</span>
                      </button>
                    </div>
                  </div>
                </template>
              </div>
            </details>

            <!-- Subsonic Disclosure -->
            <details v-if="can('platform.auth') || can('bot.manage')" class="s-disclosure">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                <span class="source-dot src-subsonic" />
                <span>Subsonic / Navidrome</span>
                <span class="summary-status">
                  {{ enabledProviders.includes('subsonic') ? 'Enabled' : 'Off' }}
                </span>
              </summary>
              <div class="disclosure-body">
                <p v-if="!can('bot.manage')" class="field-hint">
                  Managing Subsonic settings requires the Bot Management permission.
                </p>
                <p v-else-if="!subsonicLoaded" class="field-hint">
                  {{ subsonicLoadFailed ? 'Failed to load Subsonic settings. Refresh to retry.' : 'Loading Subsonic settings...' }}
                </p>
                <fieldset v-else class="clean-fieldset" :disabled="subsonicBusy !== null">
                  <div class="toggle-row">
                    <div>
                      <div class="toggle-title">Enable Subsonic source</div>
                      <div class="toggle-desc">Adds Subsonic to search, Deck, and <code>!play -u</code>.</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      class="switch"
                      :class="{ on: subsonicForm.enabled }"
                      :aria-checked="subsonicForm.enabled"
                      @click="subsonicForm.enabled = !subsonicForm.enabled"
                    />
                  </div>
                  <div class="field-row">
                    <label class="field-label" for="subsonic-server">Server URL</label>
                    <input id="subsonic-server" v-model="subsonicForm.serverUrl" type="url" class="text-input" placeholder="https://music.example.com" />
                  </div>
                  <div class="s-grid-2">
                    <div class="field-row">
                      <label class="field-label" for="subsonic-username">Username</label>
                      <input id="subsonic-username" v-model="subsonicForm.username" class="text-input" autocomplete="off" />
                    </div>
                    <div class="field-row">
                      <label class="field-label" for="subsonic-password">
                        Password
                        <span class="secret-tag" :class="{ set: subsonicHasPassword }">{{ subsonicHasPassword ? 'Set' : 'Not set' }}</span>
                      </label>
                      <input
                        id="subsonic-password"
                        v-model="subsonicForm.password"
                        type="password"
                        class="text-input"
                        autocomplete="new-password"
                        :placeholder="subsonicHasPassword ? 'Leave blank to keep saved' : 'Subsonic password'"
                      />
                    </div>
                  </div>
                  <div class="card-foot-actions">
                    <button type="button" class="btn btn-sm btn-secondary" @click="submitSubsonic('test')">
                      {{ subsonicBusy === 'test' ? 'Testing...' : 'Test connection' }}
                    </button>
                    <button type="button" class="btn btn-sm btn-accent" @click="submitSubsonic('save')">
                      {{ subsonicBusy === 'save' ? 'Saving...' : 'Save Subsonic' }}
                    </button>
                  </div>
                </fieldset>
                <p v-if="subsonicMessage" class="feedback-line" :class="subsonicMessage.tone" role="status">
                  {{ subsonicMessage.text }}
                </p>

                <template v-if="can('quality') && enabledProviders.includes('subsonic')">
                  <hr class="s-divider" />
                  <div class="field-row">
                    <div class="field-label">Subsonic stream quality</div>
                    <div class="quality-pills">
                      <button
                        v-for="q in subsonicQualityLevels"
                        :key="q.value"
                        type="button"
                        class="q-pill"
                        :class="{ active: subsonicQuality === q.value }"
                        :disabled="qualitySaving"
                        @click="setQuality(q.value, 'subsonic')"
                      >
                        <strong>{{ q.label }}</strong>
                        <span>{{ q.desc }}</span>
                      </button>
                    </div>
                  </div>
                </template>
              </div>
            </details>
          </section>
        </template>

        <!-- ===================== 3. PROXY & NETWORK ===================== -->
        <template v-if="activeCategory === 'network' && can('bot.manage')">
          <section class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">Outbound media proxy</h2>
                <p class="s-card-desc">Route yt-dlp, FFmpeg, and stream probes through one HTTP or SOCKS5 proxy (fail-closed, live reload).</p>
              </div>
              <span class="status-pill" :class="{ ok: proxyForm.enabled }">
                <span class="status-dot" :class="proxyForm.enabled ? 'online' : ''" />
                {{ proxyForm.enabled ? 'Enabled' : 'Off' }}
              </span>
            </div>

            <div class="toggle-row">
              <div>
                <div class="toggle-title">Enable proxy for media fetches</div>
                <div class="toggle-desc">Applies immediately without restarting bots or WebUI.</div>
              </div>
              <button
                type="button"
                role="switch"
                class="switch"
                :class="{ on: proxyForm.enabled }"
                :aria-checked="proxyForm.enabled"
                @click="proxyForm.enabled = !proxyForm.enabled"
              />
            </div>

            <div class="s-grid-3">
              <div class="field-row">
                <label class="field-label" for="proxy-proto">Protocol</label>
                <select id="proxy-proto" v-model="proxyForm.protocol" class="select-input">
                  <option value="http">HTTP</option>
                  <option value="socks5">SOCKS5</option>
                </select>
              </div>
              <div class="field-row">
                <label class="field-label" for="proxy-host">Host</label>
                <input id="proxy-host" v-model="proxyForm.host" class="text-input mono" autocomplete="off" placeholder="127.0.0.1" />
              </div>
              <div class="field-row">
                <label class="field-label" for="proxy-port">Port</label>
                <input id="proxy-port" v-model.number="proxyForm.port" type="number" min="1" max="65535" class="text-input mono" placeholder="7890" />
              </div>
            </div>

            <details class="s-disclosure">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                Proxy authentication (optional)
                <span v-if="proxyForm.username || proxyHasPassword" class="summary-status">Configured</span>
              </summary>
              <div class="disclosure-body">
                <div class="s-grid-2">
                  <div class="field-row">
                    <label class="field-label" for="proxy-user">Username</label>
                    <input id="proxy-user" v-model="proxyForm.username" class="text-input" autocomplete="off" placeholder="Optional" />
                  </div>
                  <div class="field-row">
                    <label class="field-label" for="proxy-pass">
                      Password
                      <span class="secret-tag" :class="{ set: proxyHasPassword }">{{ proxyHasPassword ? 'Set' : 'Not set' }}</span>
                    </label>
                    <input
                      id="proxy-pass"
                      v-model="proxyForm.password"
                      type="password"
                      class="text-input"
                      autocomplete="new-password"
                      :disabled="proxyForm.clearPassword"
                      placeholder="Leave blank to keep saved"
                    />
                  </div>
                </div>
                <label v-if="proxyHasPassword" class="inline-check">
                  <input v-model="proxyForm.clearPassword" type="checkbox" />
                  Clear saved proxy password
                </label>
              </div>
            </details>

            <div class="card-foot-actions">
              <button type="button" class="btn btn-sm btn-secondary" :disabled="proxyTesting || proxySaving" @click="testProxy">
                {{ proxyTesting ? 'Testing...' : 'Test proxy' }}
              </button>
              <button type="button" class="btn btn-sm btn-accent" :disabled="proxySaving || proxyTesting" @click="saveProxy">
                {{ proxySaving ? 'Saving...' : 'Save proxy' }}
              </button>
            </div>
            <p v-if="proxyMessage" class="feedback-line" :class="proxyMessage.tone" role="status">
              {{ proxyMessage.text }}
            </p>
          </section>

          <!-- Local WebUI Bind Disclosure -->
          <details class="s-card bind-card">
            <summary class="add-bot-summary">
              <span class="add-bot-summary-left">
                <Icon icon="mdi:lan-connect" class="add-bot-ico" />
                <span>Local WebUI bind address</span>
                <span class="summary-status mono">{{ webBindForm.webHost }}:{{ webBindForm.webPort }}</span>
              </span>
              <Icon icon="mdi:chevron-down" class="chev" />
            </summary>
            <div class="disclosure-body">
              <p class="field-hint">
                Defaults strictly to loopback (<code>127.0.0.1:19300</code>). Environment variables <code>WEB_HOST</code> and <code>WEB_PORT</code> override saved values.
              </p>
              <div class="s-grid-2">
                <div class="field-row">
                  <label class="field-label" for="web-host">Bind host</label>
                  <input id="web-host" v-model="webBindForm.webHost" class="text-input mono" placeholder="127.0.0.1" />
                </div>
                <div class="field-row">
                  <label class="field-label" for="web-port">Port</label>
                  <input id="web-port" v-model.number="webBindForm.webPort" type="number" min="1" max="65535" class="text-input mono" placeholder="19300" />
                </div>
              </div>
              <div class="card-foot-actions">
                <button type="button" class="btn btn-sm btn-secondary" :disabled="webBindSaving" @click="saveWebBind">
                  {{ webBindSaving ? 'Saving...' : 'Save bind address' }}
                </button>
              </div>
              <p v-if="webBindError" class="feedback-line warn" role="alert">{{ webBindError }}</p>
              <div v-if="restartRequiredBanner" class="restart-banner" role="status">
                <Icon icon="mdi:restart-alert" />
                <span>Updated in config. Restart TSMusicBot for the new address to take effect.</span>
              </div>
            </div>
          </details>
        </template>

        <!-- ===================== 4. ACCESS & COMMANDS ===================== -->
        <template v-if="activeCategory === 'access' && !session.isGuest.value">
          <!-- TeamSpeak Commands -->
          <section class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">TeamSpeak commands</h2>
                <p class="s-card-desc">Channel chat and PMs use the command prefix; pokes work with or without it.</p>
              </div>
            </div>

            <div class="inline-field">
              <div>
                <div class="toggle-title">Command prefix</div>
                <div class="toggle-desc">1–8 non-whitespace characters (e.g. <code>!</code> or <code>.</code>).</div>
              </div>
              <div class="inline-controls">
                <input
                  v-model="commandPrefix"
                  class="text-input mono compact-prefix"
                  maxlength="8"
                  :readonly="!can('bot.manage')"
                  placeholder="!"
                  aria-label="Command prefix"
                />
                <button
                  v-if="can('bot.manage')"
                  type="button"
                  class="btn btn-sm btn-secondary"
                  :disabled="prefixSaving || !commandPrefix.trim()"
                  @click="saveCommandPrefix"
                >
                  {{ prefixSaving ? 'Saving...' : 'Save' }}
                </button>
              </div>
            </div>
            <p v-if="prefixMessage" class="feedback-line" :class="prefixMessage.tone" role="status">
              {{ prefixMessage.text }}
            </p>

            <!-- Admin Server Groups (Admin only) -->
            <template v-if="session.isAdmin.value">
              <hr class="s-divider" />
              <div class="field-row">
                <div class="field-label">Global admin TeamSpeak Server Group IDs</div>
                <p class="field-hint">
                  Restrict administrative chat commands (<code>stop</code>, <code>clear</code>, <code>move</code>, <code>vol</code>) and merge into bot poke allow-lists. Leave empty for open channel mode.
                </p>
                <div v-if="adminGroupIds.length > 0" class="chip-list">
                  <span v-for="gid in adminGroupIds" :key="gid" class="tag-chip mono">
                    Group #{{ gid }}
                    <button type="button" :aria-label="`Remove group ${gid}`" @click="removeAdminGroup(gid)">
                      <Icon icon="mdi:close" />
                    </button>
                  </span>
                </div>
                <div class="inline-controls">
                  <input
                    v-model="newAdminGroupInput"
                    type="number"
                    min="0"
                    class="text-input mono compact-num"
                    placeholder="ID"
                    @keydown.enter.prevent="addAdminGroup"
                  />
                  <button type="button" class="btn btn-sm btn-secondary" @click="addAdminGroup">Add group</button>
                  <button type="button" class="btn btn-sm btn-accent" :disabled="adminGroupsSaving" @click="saveAdminGroups">
                    {{ adminGroupsSaving ? 'Saving...' : 'Save groups' }}
                  </button>
                </div>
              </div>
            </template>
          </section>

          <!-- Guest Mode & Users (Admin only) -->
          <section v-if="session.isAdmin.value" class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">WebUI users &amp; guest access</h2>
                <p class="s-card-desc">Manage accounts, per-user capabilities, temporary DJ grants, and visitor permissions.</p>
              </div>
            </div>

            <!-- Guest Access -->
            <div class="toggle-row">
              <div>
                <div class="toggle-title">Allow guest access</div>
                <div class="toggle-desc">Visitors can view live playback without signing in. Turning off revokes active guests immediately.</div>
              </div>
              <button
                type="button"
                role="switch"
                class="switch"
                :class="{ on: guestMode.enabled }"
                :aria-checked="guestMode.enabled"
                :disabled="guestControlsDisabled"
                @click="guestMode.enabled = !guestMode.enabled"
              />
            </div>

            <details v-if="guestMode.enabled" class="s-disclosure" open>
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                Guest permissions &amp; bot scope
              </summary>
              <div class="disclosure-body">
                <div class="check-grid">
                  <label v-for="f in GUEST_FLAGS" :key="f.token" class="inline-check">
                    <input v-model="guestMode.permissions[f.token]" type="checkbox" :disabled="guestControlsDisabled" />
                    {{ f.label }}
                  </label>
                </div>
                <hr class="s-divider" />
                <label class="inline-check">
                  <input v-model="guestMode.botsAll" type="checkbox" :disabled="guestControlsDisabled" />
                  Access all bots
                </label>
                <div v-if="!guestMode.botsAll" class="check-grid">
                  <label v-for="bot in store.bots" :key="bot.id" class="inline-check">
                    <input
                      type="checkbox"
                      :checked="guestMode.selectedBotIds.includes(bot.id)"
                      :disabled="guestControlsDisabled"
                      @change="toggleGuestBot(bot.id, ($event.target as HTMLInputElement).checked)"
                    />
                    <bdi>{{ bot.name }}</bdi>
                  </label>
                </div>
              </div>
            </details>

            <div class="card-foot-actions">
              <button type="button" class="btn btn-sm btn-secondary" :disabled="guestControlsDisabled" @click="saveGuestMode">
                {{ guestSaving ? 'Saving...' : 'Save guest settings' }}
              </button>
              <span v-if="guestMessage" class="feedback-line" :class="guestMessage.tone">{{ guestMessage.text }}</span>
            </div>

            <hr class="s-divider" />

            <!-- Users List -->
            <div class="field-label">Accounts ({{ userList.length }})</div>
            <div class="user-stack">
              <div v-for="u in userList" :key="u.id" class="user-card">
                <div class="user-card-row">
                  <div class="user-card-meta">
                    <div class="user-card-name">
                      <bdi>{{ u.username }}</bdi>
                      <span class="role-tag" :class="u.role">{{ u.role === 'admin' ? 'Admin' : 'Member' }}</span>
                      <span v-if="session.currentUser.value?.id === u.id" class="self-tag">You</span>
                    </div>
                    <div class="field-hint">Created {{ formatDate(u.createdAt) }}</div>
                  </div>
                  <div class="user-card-actions">
                    <button
                      v-if="u.role === 'member'"
                      type="button"
                      class="btn btn-sm btn-secondary"
                      :class="{ 'btn-accent': permEditingId === u.id }"
                      @click="onTogglePermEditor(u)"
                    >
                      Permissions
                    </button>
                    <button
                      v-if="u.role === 'member'"
                      type="button"
                      class="btn btn-sm btn-secondary"
                      :class="{ 'btn-accent': djEditingId === u.id }"
                      @click="djEditingId = djEditingId === u.id ? null : u.id"
                    >
                      Temp DJ
                    </button>
                    <button type="button" class="icon-btn" title="Reset password" @click="openResetPassword(u)">
                      <Icon icon="mdi:lock-reset" />
                    </button>
                    <button
                      type="button"
                      class="icon-btn"
                      :disabled="changingRoleId === u.id || isLastAdmin(u)"
                      :title="isLastAdmin(u) ? 'Cannot demote last admin' : (u.role === 'admin' ? 'Demote to Member' : 'Promote to Admin')"
                      @click="onToggleRole(u)"
                    >
                      <Icon icon="mdi:account-switch-outline" />
                    </button>
                    <button
                      type="button"
                      class="icon-btn danger-ico"
                      :disabled="session.currentUser.value?.id === u.id || isLastAdmin(u)"
                      title="Delete user"
                      @click="onDeleteUser(u)"
                    >
                      <Icon icon="mdi:delete-outline" />
                    </button>
                  </div>
                </div>

                <TemporaryDjEditor
                  v-if="u.role === 'member' && djEditingId === u.id"
                  :key="u.id"
                  :member-id="u.id"
                  :bots="store.bots"
                />

                <div v-if="permEditingId === u.id" class="perm-box">
                  <div v-if="permLoading" class="field-hint">Loading permissions...</div>
                  <template v-else>
                    <div class="field-label">Capabilities</div>
                    <div class="check-grid">
                      <label v-for="cap in CAPABILITIES" :key="cap.token" class="inline-check">
                        <input
                          type="checkbox"
                          :checked="permDraft.capabilities.includes(cap.token)"
                          @change="toggleCapability(cap.token, ($event.target as HTMLInputElement).checked)"
                        />
                        {{ cap.label }}
                      </label>
                    </div>
                    <div class="field-label">Bot access</div>
                    <label class="inline-check">
                      <input v-model="permDraft.botsAll" type="checkbox" />
                      All bots
                    </label>
                    <div v-if="!permDraft.botsAll" class="check-grid">
                      <label v-for="bot in store.bots" :key="bot.id" class="inline-check">
                        <input
                          type="checkbox"
                          :checked="permDraft.selectedBotIds.includes(bot.id)"
                          @change="toggleBotSelection(bot.id, ($event.target as HTMLInputElement).checked)"
                        />
                        <bdi>{{ bot.name }}</bdi>
                      </label>
                    </div>
                    <p v-if="permError" class="feedback-line warn">{{ permError }}</p>
                    <div class="card-foot-actions">
                      <button type="button" class="btn btn-sm btn-ghost" @click="permEditingId = null">Cancel</button>
                      <button type="button" class="btn btn-sm btn-accent" :disabled="permSaving" @click="onSavePermissions(u)">
                        {{ permSaving ? 'Saving...' : 'Save permissions' }}
                      </button>
                    </div>
                  </template>
                </div>
              </div>
            </div>

            <form class="add-user-row" @submit.prevent="onCreateUser">
              <input v-model="newUser.username" class="text-input" placeholder="Username (3–32 chars)" required />
              <input v-model="newUser.password" type="password" class="text-input" placeholder="Password (min 8)" minlength="8" required />
              <select v-model="newUser.role" class="select-input role-select">
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
              <button type="submit" class="btn btn-sm btn-accent" :disabled="creatingUser">
                {{ creatingUser ? 'Adding...' : 'Add user' }}
              </button>
            </form>
            <p v-if="userMutationError" class="feedback-line warn">{{ userMutationError }}</p>

            <!-- Audit Log Disclosure -->
            <details class="s-disclosure" @toggle="onAuditDisclosureToggle">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                Security audit log
              </summary>
              <div class="disclosure-body">
                <div class="audit-head">
                  <span class="field-hint">Recent account and permission changes</span>
                  <button type="button" class="btn btn-sm btn-ghost" :disabled="auditLoading" @click="loadAudit">
                    <Icon icon="mdi:refresh" />
                    Refresh
                  </button>
                </div>
                <p v-if="auditLoadError" class="feedback-line warn">{{ auditLoadError }}</p>
                <div v-else-if="auditEntries.length === 0 && !auditLoading" class="field-hint">No audit events recorded.</div>
                <div v-else class="audit-list">
                  <div v-for="e in auditEntries.slice(0, 40)" :key="e.id" class="audit-row">
                    <span class="mono audit-time">{{ formatDateTime(e.timestamp) }}</span>
                    <span class="audit-actor"><bdi>{{ e.actorUsername ?? '—' }}</bdi></span>
                    <span class="audit-action">{{ describeAction(e) }}</span>
                  </div>
                </div>
              </div>
            </details>
          </section>

          <!-- Personal Account & API Keys -->
          <section class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">Your account</h2>
                <p class="s-card-desc">
                  Signed in as <strong><bdi>{{ session.currentUser.value?.username }}</bdi></strong>
                  ({{ session.currentUser.value?.role === 'admin' ? 'Admin' : 'Member' }}).
                </p>
              </div>
              <button type="button" class="btn btn-sm btn-secondary" @click="onSignOut">
                <Icon icon="mdi:logout" />
                Sign out
              </button>
            </div>

            <details class="s-disclosure">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                Change password
              </summary>
              <form class="disclosure-body" @submit.prevent="onChangeOwnPassword">
                <div class="s-grid-3-equal">
                  <input v-model="ownPw.old" type="password" autocomplete="current-password" class="text-input" placeholder="Current password" required />
                  <input v-model="ownPw.new" type="password" autocomplete="new-password" minlength="8" class="text-input" placeholder="New password (8+)" required />
                  <input v-model="ownPw.confirm" type="password" autocomplete="new-password" minlength="8" class="text-input" placeholder="Confirm new" required />
                </div>
                <div class="card-foot-actions">
                  <button type="submit" class="btn btn-sm btn-secondary" :disabled="changingOwnPw">
                    {{ changingOwnPw ? 'Updating...' : 'Update password' }}
                  </button>
                  <span v-if="ownPwError" class="feedback-line warn">{{ ownPwError }}</span>
                  <span v-if="ownPwSuccess" class="feedback-line ok">{{ ownPwSuccess }}</span>
                </div>
              </form>
            </details>

            <details class="s-disclosure">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                Personal REST API keys
                <span v-if="apiKeyList.length > 0" class="summary-status mono">{{ apiKeyList.length }}</span>
              </summary>
              <div class="disclosure-body">
                <p class="field-hint">
                  Send via <code>Authorization: Bearer</code> or <code>X-API-Key</code>. Inherits your permissions; plaintext is shown once.
                </p>
                <div v-if="apiKeyList.length > 0" class="user-stack">
                  <div v-for="k in apiKeyList" :key="k.id" class="user-card-row api-key-row">
                    <div>
                      <div class="toggle-title"><bdi>{{ k.name }}</bdi></div>
                      <div class="field-hint mono">
                        {{ k.keyPrefix }}... · {{ k.lastUsedAt ? `Used ${formatDate(k.lastUsedAt)}` : 'Never used' }}
                      </div>
                    </div>
                    <button type="button" class="icon-btn danger-ico" title="Revoke key" @click="onRevokeApiKey(k)">
                      <Icon icon="mdi:delete-outline" />
                    </button>
                  </div>
                </div>
                <form class="inline-controls" @submit.prevent="onCreateApiKey">
                  <input v-model="newApiKeyName" class="text-input" placeholder="Key name (e.g. stream-deck)" maxlength="64" required />
                  <button type="submit" class="btn btn-sm btn-secondary" :disabled="creatingApiKey">
                    {{ creatingApiKey ? 'Creating...' : 'Create key' }}
                  </button>
                </form>
                <p v-if="apiKeyMutationError" class="feedback-line warn">{{ apiKeyMutationError }}</p>
              </div>
            </details>
          </section>
        </template>

        <!-- ===================== 5. APPEARANCE ===================== -->
        <template v-if="activeCategory === 'appearance'">
          <section class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">Theme</h2>
                <p class="s-card-desc">Choose between Studio Dark, crisp Light, or follow your operating system.</p>
              </div>
            </div>

            <div class="theme-cards" role="radiogroup" aria-label="Theme mode">
              <button
                type="button"
                class="theme-card"
                :class="{ active: store.themePreference === 'dark' }"
                :aria-pressed="store.themePreference === 'dark'"
                @click="store.setThemePreference('dark')"
              >
                <div class="theme-preview">
                  <div style="background:#0c0e11" />
                  <div style="background:#121417; padding:8px; display:flex; flex-direction:column; gap:5px">
                    <div style="height:8px; width:65%; border-radius:4px; background:#21252c" />
                    <div style="height:6px; width:45%; border-radius:4px; background:var(--accent)" />
                  </div>
                </div>
                <span class="theme-card-label">Dark</span>
              </button>

              <button
                type="button"
                class="theme-card"
                :class="{ active: store.themePreference === 'light' }"
                :aria-pressed="store.themePreference === 'light'"
                @click="store.setThemePreference('light')"
              >
                <div class="theme-preview">
                  <div style="background:#f3f4f6" />
                  <div style="background:#fafafa; padding:8px; display:flex; flex-direction:column; gap:5px">
                    <div style="height:8px; width:65%; border-radius:4px; background:#e5e7eb" />
                    <div style="height:6px; width:45%; border-radius:4px; background:var(--accent)" />
                  </div>
                </div>
                <span class="theme-card-label">Light</span>
              </button>

              <button
                type="button"
                class="theme-card"
                :class="{ active: store.themePreference === 'system' }"
                :aria-pressed="store.themePreference === 'system'"
                @click="store.setThemePreference('system')"
              >
                <div class="theme-preview">
                  <div style="background:#0c0e11" />
                  <div style="background:linear-gradient(135deg, #121417 50%, #fafafa 50%)" />
                </div>
                <span class="theme-card-label">System</span>
              </button>
            </div>
          </section>

          <section class="s-card">
            <div class="s-card-head">
              <div>
                <h2 class="s-card-title">Accent color</h2>
                <p class="s-card-desc">Applied to playback progress, switches, and active highlights.</p>
              </div>
            </div>

            <div class="accent-row" role="group" aria-label="Preset accent colors">
              <button
                v-for="preset in ACCENT_PRESETS"
                :key="preset.color"
                type="button"
                class="accent-opt"
                :class="{ active: store.accentColor === preset.color }"
                :aria-pressed="store.accentColor === preset.color"
                @click="chooseAccent(preset.color)"
              >
                <span class="accent-dot" :style="{ background: preset.color }" />
                <span>{{ preset.name }}</span>
              </button>
            </div>

            <div class="accent-custom-row">
              <AccentColorPicker :model-value="store.accentColor" @update:model-value="chooseAccent" />
              <button type="button" class="btn btn-sm btn-ghost" @click="chooseAccent(DEFAULT_ACCENT)">
                Reset to default
              </button>
            </div>

            <div class="card-foot-actions">
              <button
                type="button"
                class="btn btn-sm btn-accent"
                :disabled="accentSaving || !accentDirty"
                @click="saveAccent"
              >
                {{ accentSaving ? 'Saving...' : 'Save accent' }}
              </button>
              <span class="field-hint">{{ accentDirty ? 'Unsaved changes' : 'Saved' }}</span>
            </div>
            <p v-if="accentSaveError" class="feedback-line warn" aria-live="polite">{{ accentSaveError }}</p>
          </section>
        </template>
      </div>
    </div>

    <!-- Edit Bot Modal -->
    <Teleport to="body">
      <div v-if="editingBot" class="modal-backdrop" @click.self="editingBot = null">
        <div class="modal-box" role="dialog" aria-modal="true" aria-label="Edit bot instance">
          <div class="modal-head">
            <h3 class="modal-title">Edit bot instance</h3>
            <button type="button" class="icon-btn" aria-label="Close" @click="editingBot = null">
              <Icon icon="mdi:close" />
            </button>
          </div>
          <div class="modal-body">
            <div class="s-grid-2">
              <div class="field-row">
                <label class="field-label">Display name</label>
                <input v-model="editForm.name" class="text-input" />
              </div>
              <div class="field-row">
                <label class="field-label">TeamSpeak nickname</label>
                <input v-model="editForm.nickname" class="text-input" />
              </div>
            </div>

            <div class="s-grid-3">
              <div class="field-row">
                <label class="field-label">Protocol</label>
                <select v-model="editForm.serverProtocol" class="select-input">
                  <option value="">Auto</option>
                  <option value="ts3">TS3</option>
                  <option value="ts6">TS6</option>
                </select>
              </div>
              <div class="field-row">
                <label class="field-label">Server address</label>
                <input v-model="editForm.serverAddress" class="text-input" placeholder="ts.example.com" />
              </div>
              <div class="field-row">
                <label class="field-label">Port</label>
                <input v-model.number="editForm.serverPort" type="number" min="1" max="65535" class="text-input mono" />
              </div>
            </div>

            <div class="s-grid-2">
              <div class="field-row">
                <label class="field-label">Default channel name</label>
                <input v-model="editForm.defaultChannel" :disabled="!!editForm.channelId" class="text-input" placeholder="Music" />
              </div>
              <div class="field-row">
                <label class="field-label">Default channel ID</label>
                <input v-model="editForm.channelId" :disabled="!!editForm.defaultChannel" class="text-input mono" placeholder="e.g. 12" />
              </div>
            </div>

            <div class="toggle-row">
              <div>
                <div class="toggle-title">Auto-start on boot</div>
                <div class="toggle-desc">Connect automatically when TSMusicBot starts.</div>
              </div>
              <button
                type="button"
                role="switch"
                class="switch"
                :class="{ on: editForm.autoStart }"
                :aria-checked="editForm.autoStart"
                @click="editForm.autoStart = !editForm.autoStart"
              />
            </div>

            <details class="s-disclosure">
              <summary>
                <Icon icon="mdi:chevron-down" class="chev" />
                Passwords, TS6 key, poke allow-list &amp; avatar
              </summary>
              <div class="disclosure-body">
                <div class="s-grid-2">
                  <div class="field-row">
                    <label class="field-label">
                      Channel password
                      <span class="secret-tag" :class="{ set: editHasChannelPassword }">{{ editHasChannelPassword ? 'Set' : 'Not set' }}</span>
                    </label>
                    <input v-model="editForm.channelPassword" type="password" class="text-input" :disabled="editForm.clearChannelPassword" placeholder="Keep saved" />
                    <label v-if="editHasChannelPassword" class="inline-check">
                      <input v-model="editForm.clearChannelPassword" type="checkbox" /> Clear saved
                    </label>
                  </div>
                  <div class="field-row">
                    <label class="field-label">
                      Server password
                      <span class="secret-tag" :class="{ set: editHasServerPassword }">{{ editHasServerPassword ? 'Set' : 'Not set' }}</span>
                    </label>
                    <input v-model="editForm.serverPassword" type="password" class="text-input" :disabled="editForm.clearServerPassword" placeholder="Keep saved" />
                    <label v-if="editHasServerPassword" class="inline-check">
                      <input v-model="editForm.clearServerPassword" type="checkbox" /> Clear saved
                    </label>
                  </div>
                </div>
                <div class="field-row">
                  <label class="field-label">
                    TS6 Query API key
                    <span class="secret-tag" :class="{ set: editHasTs6ApiKey }">{{ editHasTs6ApiKey ? 'Set' : 'Not set' }}</span>
                  </label>
                  <input v-model="editForm.ts6ApiKey" type="password" class="text-input" :disabled="editForm.clearTs6ApiKey" placeholder="Keep saved" />
                  <label v-if="editHasTs6ApiKey" class="inline-check">
                    <input v-model="editForm.clearTs6ApiKey" type="checkbox" /> Clear saved
                  </label>
                </div>
                <div class="field-row">
                  <label class="field-label">Allowed Server Groups (Poke)</label>
                  <input v-model="editForm.allowedGroupsText" class="text-input" placeholder="e.g. 6, 12" />
                </div>
                <div class="field-row">
                  <label class="field-label">Allowed Client UIDs (Poke)</label>
                  <textarea v-model="editForm.allowedUsersText" class="textarea-input" rows="2" placeholder="One UID per line or comma-separated" />
                </div>
                <div class="field-row">
                  <div class="field-label">Custom avatar</div>
                  <CustomAvatarRow :bot-id="editingBot" />
                </div>
              </div>
            </details>

            <p v-if="editBotError" class="feedback-line warn">{{ editBotError }}</p>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-sm btn-secondary" @click="editingBot = null">Cancel</button>
            <button type="button" class="btn btn-sm btn-accent" @click="saveEditBot">Save changes</button>
          </div>
        </div>
      </div>

      <!-- Reset Password Modal -->
      <div v-if="resetTarget" class="modal-backdrop" @click.self="resetTarget = null">
        <div class="modal-box modal-sm" role="dialog" aria-modal="true">
          <h3 class="modal-title">Reset password for <bdi>{{ resetTarget.username }}</bdi></h3>
          <p class="field-hint">All active sessions for this user will be signed out.</p>
          <div class="field-row">
            <label class="field-label">New password (min 8 characters)</label>
            <input v-model="resetPassword" type="password" class="text-input" minlength="8" />
          </div>
          <p v-if="resetError" class="feedback-line warn">{{ resetError }}</p>
          <div class="modal-foot">
            <button type="button" class="btn btn-sm btn-secondary" @click="resetTarget = null">Cancel</button>
            <button type="button" class="btn btn-sm btn-accent" :disabled="resettingPw" @click="onConfirmReset">
              {{ resettingPw ? 'Saving...' : 'Confirm reset' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Created API Key Modal -->
      <div v-if="createdKey" class="modal-backdrop" @click.self="createdKey = null">
        <div class="modal-box modal-sm" role="dialog" aria-modal="true">
          <h3 class="modal-title">API key "<bdi>{{ createdKey.key.name }}</bdi>" created</h3>
          <p class="field-hint">Copy this key now. It will not be shown again once closed.</p>
          <div class="apikey-raw-row">
            <code class="apikey-raw mono">{{ createdKey.rawKey }}</code>
            <button type="button" class="btn btn-sm btn-secondary" @click="copyCreatedKey">
              {{ keyCopied ? 'Copied' : 'Copy' }}
            </button>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-sm btn-accent" @click="createdKey = null">Done</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import RoomControls from '../components/RoomControls.vue';
import AvatarUpload from '../components/AvatarUpload.vue';
import CustomAvatarRow from '../components/CustomAvatarRow.vue';
import AccentColorPicker from '../components/AccentColorPicker.vue';
import TemporaryDjEditor from '../components/TemporaryDjEditor.vue';
import { usePlayerStore, type BotStatus } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { ACCENT_PRESETS, DEFAULT_ACCENT, readGuestAccent } from '../styles/accent.js';

const store = usePlayerStore();
const session = useSession();
const router = useRouter();
const { can } = session;

async function onSignOut() {
  await session.logout();
  void router.replace({ name: 'login' });
}

// 5 Calm Categories
const settingsCategories = [
  { id: 'bots', title: 'Bots', icon: 'mdi:robot-outline' },
  { id: 'music', title: 'Music & audio', icon: 'mdi:music-box-multiple-outline' },
  { id: 'network', title: 'Proxy', icon: 'mdi:shield-link-variant-outline' },
  { id: 'access', title: 'Access & commands', icon: 'mdi:shield-account-outline' },
  { id: 'appearance', title: 'Appearance', icon: 'mdi:palette-outline' },
] as const;

type SettingsCategoryId = typeof settingsCategories[number]['id'];
const contentTop = ref<HTMLElement | null>(null);

const visibleCategories = computed(() =>
  settingsCategories.filter((cat) => {
    if (session.isGuest.value) return cat.id === 'appearance';
    if (cat.id === 'bots' || cat.id === 'network') return can('bot.manage');
    if (cat.id === 'music') return can('bot.manage') || can('platform.auth') || can('quality');
    return true;
  }),
);

const activeCategory = ref<SettingsCategoryId>(visibleCategories.value[0]!.id);
watch(visibleCategories, (cats) => {
  if (!cats.some((c) => c.id === activeCategory.value)) activeCategory.value = cats[0]!.id;
});

async function selectCategory(id: SettingsCategoryId) {
  activeCategory.value = id;
  await nextTick();
  contentTop.value?.focus({ preventScroll: true });
}

function botDotClass(bot: BotStatus) {
  if (!bot.connected) return 'offline';
  if (bot.paused) return 'paused';
  if (bot.playing) return 'online';
  return '';
}

function botPillClass(bot: BotStatus) {
  if (!bot.connected) return '';
  if (bot.paused) return 'warn';
  if (bot.playing) return 'ok';
  return '';
}

function botStatusText(bot: BotStatus) {
  if (!bot.connected) return 'Offline';
  if (bot.playing && !bot.paused) return 'On air';
  if (bot.paused) return 'Paused';
  return 'Idle';
}

function parseGroupList(text: string): number[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n >= 0);
}

function parseUidList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[\n,]/)) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

// Create bot form
const newBotName = ref('');
const newBotServer = ref('');
const newBotPort = ref(9987);
const newBotProtocol = ref<'' | 'ts3' | 'ts6'>('');
const newBotTs6ApiKey = ref('');
const newBotNickname = ref('MusicBot');
const newBotChannel = ref('');
const newBotChannelId = ref('');
const newBotChannelPassword = ref('');
const newBotServerPassword = ref('');
const newBotAllowedGroupsText = ref('');
const newBotAllowedUsersText = ref('');
const newBotAvatar = ref<string | null>(null);
const createBotError = ref('');

// Edit bot modal
const editingBot = ref<string | null>(null);
const editHasTs6ApiKey = ref(false);
const editHasChannelPassword = ref(false);
const editHasServerPassword = ref(false);
const editBotError = ref('');
const editForm = reactive({
  name: '',
  serverAddress: '',
  serverPort: 9987,
  serverProtocol: '' as '' | 'ts3' | 'ts6',
  ts6ApiKey: '',
  clearTs6ApiKey: false,
  nickname: '',
  defaultChannel: '',
  channelId: '',
  channelPassword: '',
  clearChannelPassword: false,
  serverPassword: '',
  clearServerPassword: false,
  autoStart: false,
  allowedGroupsText: '',
  allowedUsersText: '',
});

// Command prefix (editable for bot.manage via POST /api/bot/settings)
const commandPrefix = ref('!');
const prefixSaving = ref(false);
const prefixMessage = ref<{ text: string; tone: 'ok' | 'warn' } | null>(null);

async function saveCommandPrefix() {
  const value = commandPrefix.value.trim();
  if (!value || prefixSaving.value) return;
  prefixSaving.value = true;
  prefixMessage.value = null;
  try {
    const res = await axios.post('/api/bot/settings', { commandPrefix: value });
    commandPrefix.value = res.data?.commandPrefix ?? value;
    prefixMessage.value = { tone: 'ok', text: `Command prefix updated to "${commandPrefix.value}".` };
  } catch (err: any) {
    prefixMessage.value = {
      tone: 'warn',
      text: err?.response?.data?.error || 'Failed to update command prefix.',
    };
  } finally {
    prefixSaving.value = false;
  }
}

// Proxy settings
const proxyForm = reactive({
  enabled: false,
  protocol: 'http' as 'http' | 'socks5',
  host: '',
  port: 7890,
  username: '',
  password: '',
  clearPassword: false,
});
const proxyHasPassword = ref(false);
const proxySaving = ref(false);
const proxyTesting = ref(false);
const proxyMessage = ref<{ text: string; tone: 'ok' | 'warn' } | null>(null);

function applyProxyFromServer(p: any) {
  if (!p || typeof p !== 'object') return;
  proxyForm.enabled = p.enabled === true;
  proxyForm.protocol = p.protocol === 'socks5' ? 'socks5' : 'http';
  proxyForm.host = typeof p.host === 'string' ? p.host : '';
  proxyForm.port = typeof p.port === 'number' && Number.isInteger(p.port) ? p.port : 7890;
  proxyForm.username = typeof p.username === 'string' ? p.username : '';
  proxyForm.password = '';
  proxyForm.clearPassword = false;
  proxyHasPassword.value = Boolean(p.hasPassword);
}

async function saveProxy() {
  proxySaving.value = true;
  proxyMessage.value = null;
  try {
    const payload: Record<string, unknown> = {
      enabled: proxyForm.enabled,
      protocol: proxyForm.protocol,
      host: proxyForm.host.trim(),
      port: Number(proxyForm.port),
      username: proxyForm.username.trim(),
      ...(proxyForm.clearPassword
        ? { clearPassword: true }
        : proxyForm.password
          ? { password: proxyForm.password }
          : {}),
    };
    const res = await axios.post('/api/bot/settings', { proxy: payload });
    applyProxyFromServer(res.data?.proxy);
    proxyMessage.value = { tone: 'ok', text: 'Proxy settings saved and applied live.' };
  } catch (err: any) {
    proxyMessage.value = {
      tone: 'warn',
      text: err?.response?.data?.error || 'Failed to save proxy settings.',
    };
  } finally {
    proxySaving.value = false;
  }
}

async function testProxy() {
  proxyTesting.value = true;
  proxyMessage.value = null;
  try {
    const res = await axios.post('/api/bot/settings/proxy/test', {
      enabled: true,
      protocol: proxyForm.protocol,
      host: proxyForm.host.trim(),
      port: Number(proxyForm.port),
      username: proxyForm.username.trim(),
      ...(proxyForm.clearPassword
        ? { clearPassword: true }
        : proxyForm.password
          ? { password: proxyForm.password }
          : {}),
    });
    if (res.data?.ok) {
      const latency = typeof res.data.latencyMs === 'number' ? ` (${res.data.latencyMs} ms)` : '';
      proxyMessage.value = { tone: 'ok', text: `Proxy connection succeeded${latency}.` };
    } else {
      proxyMessage.value = { tone: 'warn', text: res.data?.error || 'Proxy test failed.' };
    }
  } catch (err: any) {
    proxyMessage.value = {
      tone: 'warn',
      text: err?.response?.data?.error || 'Proxy test failed.',
    };
  } finally {
    proxyTesting.value = false;
  }
}

// WebUI bind
const webBindForm = reactive({ webHost: '127.0.0.1', webPort: 19300 });
const webBindSaving = ref(false);
const webBindError = ref('');
const restartRequiredBanner = ref(false);

async function saveWebBind() {
  webBindSaving.value = true;
  webBindError.value = '';
  try {
    const res = await axios.post('/api/bot/settings', {
      webHost: webBindForm.webHost.trim(),
      webPort: Number(webBindForm.webPort),
    });
    webBindForm.webHost = res.data?.webHost ?? webBindForm.webHost;
    webBindForm.webPort = res.data?.webPort ?? webBindForm.webPort;
    if (res.data?.restartRequired) restartRequiredBanner.value = true;
    else store.notify('Server binding unchanged', 'info');
  } catch (err: any) {
    webBindError.value = err?.response?.data?.error || 'Failed to save server binding.';
  } finally {
    webBindSaving.value = false;
  }
}

// Audio Sources
const FREE_SOURCES = [
  { id: 'youtube', label: 'YouTube', desc: 'Search and stream via yt-dlp.' },
  { id: 'soundcloud', label: 'SoundCloud', desc: 'Stream via yt-dlp with automatic DRM fallback.' },
  { id: 'stream', label: 'Direct streams & radio', desc: 'Play public HTTP, Icecast, and HLS audio URLs.' },
] as const;

const enabledProviders = ref<string[]>([]);
const enabledProvidersLoaded = ref(false);
const freeSourcesSaving = ref(false);
const freeSourcesMessage = ref('');

async function toggleFreeSource(id: string, checked: boolean) {
  if (!enabledProvidersLoaded.value || freeSourcesSaving.value) return;
  freeSourcesSaving.value = true;
  freeSourcesMessage.value = '';
  const next = checked
    ? [...new Set([...enabledProviders.value, id])]
    : enabledProviders.value.filter((p) => p !== id);
  try {
    const res = await axios.post('/api/bot/settings', { enabledProviders: next });
    if (Array.isArray(res.data?.enabledProviders)) {
      enabledProviders.value = res.data.enabledProviders;
      defaultPlatformForm.value = res.data.defaultPlatform ?? '';
      await refreshLibrarySources();
    }
    freeSourcesMessage.value = 'Audio sources updated.';
  } catch (err: any) {
    store.notify(err?.response?.data?.error || 'Failed to update sources', 'error');
  } finally {
    freeSourcesSaving.value = false;
  }
}

// Quality
const subsonicQuality = ref('direct');
const qualitySaving = ref(false);
const subsonicQualityLevels = [
  { value: 'direct', label: 'Default', desc: 'Server' },
  { value: 'standard', label: '128k', desc: 'Standard' },
  { value: 'higher', label: '192k', desc: 'High' },
  { value: 'exhigh', label: '320k', desc: 'Very high' },
  { value: 'lossless', label: 'FLAC', desc: 'Lossless' },
  { value: 'hires', label: 'Original', desc: 'Direct' },
];
const jellyfinQuality = ref('direct');
const jellyfinQualityLevels = [
  { value: 'direct', label: 'Direct', desc: 'Original' },
  { value: '320', label: '320k', desc: 'Transcode' },
  { value: '192', label: '192k', desc: 'Transcode' },
  { value: '128', label: '128k', desc: 'Transcode' },
];

async function loadQuality() {
  try {
    const res = await axios.get('/api/music/quality');
    subsonicQuality.value = res.data.subsonic || 'direct';
    jellyfinQuality.value = res.data.jellyfin || 'direct';
  } catch { /* ignore */ }
}

async function setQuality(q: string, platform: 'subsonic') {
  if (qualitySaving.value) return;
  qualitySaving.value = true;
  try {
    await axios.post('/api/music/quality', { quality: q, platform });
    subsonicQuality.value = q;
  } catch {
    store.notify('Failed to save audio quality', 'error');
  } finally {
    qualitySaving.value = false;
  }
}

async function setJellyfinQuality(q: string) {
  jellyfinQuality.value = q;
  try {
    await axios.post('/api/music/quality', { quality: q, platform: 'jellyfin' });
  } catch { /* ignore */ }
}

// Default source
const PROVIDER_LABELS: Record<string, string> = {
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  stream: 'Direct Stream',
  jellyfin: 'Jellyfin',
  subsonic: 'Subsonic',
};
const defaultPlatformForm = ref('');
const defaultSourceSaving = ref(false);
const defaultSourceMessage = ref('');
const defaultSourceMessageTone = ref<'ok' | 'warn'>('ok');
const defaultSourceOptions = computed(() =>
  enabledProviders.value
    .filter((p) => p in PROVIDER_LABELS)
    .map((p) => ({ value: p, label: PROVIDER_LABELS[p] })),
);

async function saveDefaultSource() {
  defaultSourceSaving.value = true;
  defaultSourceMessage.value = '';
  try {
    const res = await axios.post('/api/bot/settings', { defaultPlatform: defaultPlatformForm.value || null });
    defaultPlatformForm.value = res.data?.defaultPlatform ?? '';
    await store.fetchProviders();
    defaultSourceMessageTone.value = 'ok';
    defaultSourceMessage.value = 'Default source saved.';
  } catch (err: any) {
    defaultSourceMessageTone.value = 'warn';
    defaultSourceMessage.value = err?.response?.status === 403 ? 'Permission denied' : 'Failed to save default source.';
  } finally {
    defaultSourceSaving.value = false;
  }
}

// Jellyfin & Subsonic
const jellyfinAuth = reactive({ loggedIn: false, nickname: '' });
const jellyfinForm = reactive({
  serverUrl: '',
  authMode: 'userpass' as 'userpass' | 'apikey',
  username: '',
  password: '',
  apiKey: '',
  userId: '',
});
const jellyfinHasPassword = ref(false);
const jellyfinHasApiKey = ref(false);
const jellyfinSaving = ref(false);
const jellyfinTesting = ref(false);
const jellyfinMessage = ref('');
const jellyfinMessageTone = ref<'ok' | 'warn'>('ok');
const jellyfinEnabledForm = ref(false);

const subsonicForm = reactive({ enabled: false, serverUrl: '', username: '', password: '' });
const subsonicLoaded = ref(false);
const subsonicLoadFailed = ref(false);
const subsonicHasPassword = ref(false);
const subsonicBusy = ref<'test' | 'save' | null>(null);
const subsonicMessage = ref<{ text: string; tone: 'ok' | 'warn' } | null>(null);

function applySubsonicConfig(config?: { serverUrl: string; username: string; hasPassword: boolean }, enabled = false) {
  if (!config) return;
  Object.assign(subsonicForm, { enabled, serverUrl: config.serverUrl, username: config.username, password: '' });
  subsonicHasPassword.value = config.hasPassword;
  subsonicLoaded.value = true;
  subsonicLoadFailed.value = false;
}

function refreshLibrarySources() {
  const separate = store.enabledProviders.filter((p) => p === 'local');
  store.setProviders([...enabledProviders.value, ...separate], defaultPlatformForm.value);
  store.lastFetchTime = 0;
  return store.fetchProviders();
}

async function submitSubsonic(action: 'test' | 'save') {
  subsonicBusy.value = action;
  subsonicMessage.value = null;
  const { enabled, ...connection } = subsonicForm;
  try {
    if (action === 'test') {
      const { data } = await axios.post('/api/auth/subsonic/test', connection);
      subsonicMessage.value = data.ok
        ? { tone: 'ok', text: ['Connected', data.serverName, data.version].filter(Boolean).join(' · ') }
        : { tone: 'warn', text: data.error ?? 'Connection failed' };
      return;
    }
    const payload: Record<string, unknown> = { subsonic: connection };
    if (enabledProvidersLoaded.value) {
      const others = enabledProviders.value.filter((p) => p !== 'subsonic');
      payload.enabledProviders = enabled ? [...others, 'subsonic'] : others;
    }
    const { data } = await axios.post('/api/bot/settings', payload);
    enabledProviders.value = data.enabledProviders;
    enabledProvidersLoaded.value = true;
    applySubsonicConfig(data.subsonic, Array.isArray(data.enabledProviders) && data.enabledProviders.includes('subsonic'));
    defaultPlatformForm.value = data.defaultPlatform ?? '';
    await refreshLibrarySources();
    subsonicMessage.value = { tone: 'ok', text: 'Subsonic settings saved.' };
  } catch (err: any) {
    subsonicMessage.value = { tone: 'warn', text: err?.response?.data?.error ?? 'Subsonic request failed' };
  } finally {
    subsonicBusy.value = null;
  }
}

function applyJellyfinConfig(jf: any) {
  if (!jf || typeof jf !== 'object') return;
  jellyfinForm.serverUrl = typeof jf.serverUrl === 'string' ? jf.serverUrl : '';
  if (jf.authMode === 'userpass' || jf.authMode === 'apikey') jellyfinForm.authMode = jf.authMode;
  jellyfinForm.username = typeof jf.username === 'string' ? jf.username : '';
  jellyfinForm.userId = typeof jf.userId === 'string' ? jf.userId : '';
  jellyfinForm.password = '';
  jellyfinForm.apiKey = '';
  jellyfinHasPassword.value = Boolean(jf.hasPassword);
  jellyfinHasApiKey.value = Boolean(jf.hasApiKey);
}

async function saveJellyfin() {
  jellyfinSaving.value = true;
  jellyfinMessage.value = '';
  try {
    const payload: Record<string, unknown> = { jellyfin: { ...jellyfinForm } };
    if (enabledProvidersLoaded.value) {
      const others = enabledProviders.value.filter((p) => p !== 'jellyfin');
      payload.enabledProviders = jellyfinEnabledForm.value ? [...others, 'jellyfin'] : others;
    }
    const res = await axios.post('/api/bot/settings', payload);
    applyJellyfinConfig(res.data?.jellyfin);
    if (Array.isArray(res.data?.enabledProviders)) {
      enabledProviders.value = res.data.enabledProviders;
      jellyfinEnabledForm.value = res.data.enabledProviders.includes('jellyfin');
      enabledProvidersLoaded.value = true;
      void refreshLibrarySources();
    }
    if (res.data && 'defaultPlatform' in res.data) defaultPlatformForm.value = res.data.defaultPlatform ?? '';
    jellyfinMessageTone.value = 'ok';
    jellyfinMessage.value = 'Jellyfin settings saved.';
    await checkAuthStatus();
  } catch (err: any) {
    jellyfinMessageTone.value = 'warn';
    jellyfinMessage.value = err?.response?.status === 403 ? 'Permission denied' : 'Failed to save Jellyfin settings';
  } finally {
    jellyfinSaving.value = false;
  }
}

async function testJellyfin() {
  jellyfinTesting.value = true;
  jellyfinMessage.value = '';
  try {
    const res = await axios.post('/api/auth/jellyfin/test', { ...jellyfinForm });
    jellyfinMessageTone.value = res.data?.ok ? 'ok' : 'warn';
    jellyfinMessage.value = res.data?.ok
      ? `Connected: ${res.data.serverName ?? 'Jellyfin'} ${res.data.version ?? ''}`
      : `Connection failed: ${res.data?.error ?? 'Unknown error'}`;
  } catch {
    jellyfinMessageTone.value = 'warn';
    jellyfinMessage.value = 'Test request failed.';
  } finally {
    jellyfinTesting.value = false;
  }
}

async function checkAuthStatus() {
  try {
    const jRes = await axios.get('/api/auth/status', { params: { platform: 'jellyfin' } });
    jellyfinAuth.loggedIn = Boolean(jRes.data?.loggedIn);
    jellyfinAuth.nickname = jRes.data?.nickname ?? '';
  } catch { /* ignore */ }
}

// Bot CRUD
async function createBot() {
  createBotError.value = '';
  if (!newBotName.value.trim() || !newBotServer.value.trim()) {
    createBotError.value = 'Display name and server address are required.';
    return;
  }
  try {
    const res = await axios.post('/api/bot', {
      name: newBotName.value.trim(),
      serverAddress: newBotServer.value.trim(),
      serverPort: newBotPort.value || 9987,
      serverProtocol: newBotProtocol.value,
      ts6ApiKey: newBotTs6ApiKey.value || undefined,
      nickname: newBotNickname.value.trim() || newBotName.value.trim(),
      defaultChannel: newBotChannel.value.trim() || undefined,
      channelId: newBotChannelId.value.trim() || undefined,
      channelPassword: newBotChannelPassword.value || undefined,
      serverPassword: newBotServerPassword.value || undefined,
      allowedGroups: parseGroupList(newBotAllowedGroupsText.value),
      allowedUsers: parseUidList(newBotAllowedUsersText.value),
      autoStart: false,
    });
    if (newBotAvatar.value && res.data?.id) {
      await axios.put(`/api/bot/${res.data.id}/avatar`, { dataUrl: newBotAvatar.value }).catch(() => {});
    }
    newBotName.value = '';
    newBotServer.value = '';
    newBotPort.value = 9987;
    newBotProtocol.value = '';
    newBotTs6ApiKey.value = '';
    newBotNickname.value = 'MusicBot';
    newBotChannel.value = '';
    newBotChannelId.value = '';
    newBotChannelPassword.value = '';
    newBotServerPassword.value = '';
    newBotAllowedGroupsText.value = '';
    newBotAllowedUsersText.value = '';
    newBotAvatar.value = null;
    await store.fetchBots();
    store.notify('Bot instance created', 'info');
  } catch (err: any) {
    createBotError.value = err?.response?.data?.error || 'Failed to create bot instance.';
  }
}

async function deleteBot(botId: string, botName: string) {
  if (!confirm(`Delete bot "${botName}"? This action cannot be undone.`)) return;
  try {
    await axios.delete(`/api/bot/${botId}`);
    if (store.activeBotId === botId) store.activeBotId = null;
    store.removeBotStatus(botId);
    await store.fetchBots();
  } catch {
    store.notify('Failed to delete bot', 'error');
  }
}

async function openEditBot(bot: BotStatus) {
  editingBot.value = bot.id;
  editBotError.value = '';
  editForm.name = bot.name;
  editForm.ts6ApiKey = '';
  editForm.clearTs6ApiKey = false;
  editForm.channelPassword = '';
  editForm.clearChannelPassword = false;
  editForm.serverPassword = '';
  editForm.clearServerPassword = false;
  try {
    const res = await axios.get(`/api/bot/${bot.id}/config`);
    editForm.serverAddress = res.data.serverAddress ?? '';
    editForm.serverPort = res.data.serverPort ?? 9987;
    editForm.serverProtocol = (res.data.serverProtocol ?? '') as '' | 'ts3' | 'ts6';
    editHasTs6ApiKey.value = Boolean(res.data.hasTs6ApiKey);
    editHasChannelPassword.value = Boolean(res.data.hasChannelPassword);
    editHasServerPassword.value = Boolean(res.data.hasServerPassword);
    editForm.nickname = res.data.nickname ?? '';
    editForm.defaultChannel = res.data.defaultChannel ?? '';
    editForm.channelId = res.data.channelId ?? '';
    editForm.autoStart = Boolean(res.data.autoStart);
    editForm.allowedGroupsText = Array.isArray(res.data.allowedGroups) ? res.data.allowedGroups.join(', ') : '';
    editForm.allowedUsersText = Array.isArray(res.data.allowedUsers) ? res.data.allowedUsers.join('\n') : '';
  } catch {
    editForm.serverAddress = '';
    editForm.serverPort = 9987;
    editForm.nickname = bot.name;
  }
}

async function saveEditBot() {
  if (!editingBot.value) return;
  editBotError.value = '';
  try {
    const res = await axios.put(`/api/bot/${editingBot.value}`, {
      name: editForm.name.trim(),
      serverAddress: editForm.serverAddress.trim(),
      serverPort: Number(editForm.serverPort),
      serverProtocol: editForm.serverProtocol,
      ...(editForm.clearTs6ApiKey ? { clearTs6ApiKey: true } : editForm.ts6ApiKey ? { ts6ApiKey: editForm.ts6ApiKey } : {}),
      nickname: editForm.nickname.trim(),
      defaultChannel: editForm.defaultChannel.trim(),
      channelId: editForm.channelId.trim(),
      ...(editForm.clearChannelPassword ? { clearChannelPassword: true } : editForm.channelPassword ? { channelPassword: editForm.channelPassword } : {}),
      ...(editForm.clearServerPassword ? { clearServerPassword: true } : editForm.serverPassword ? { serverPassword: editForm.serverPassword } : {}),
      autoStart: editForm.autoStart,
      allowedGroups: parseGroupList(editForm.allowedGroupsText),
      allowedUsers: parseUidList(editForm.allowedUsersText),
    });
    editingBot.value = null;
    await store.fetchBots();
    if (res.data?.moveError) store.notify(`Saved, but channel move failed: ${res.data.moveError}`, 'error');
    else store.notify(res.data?.moved ? 'Bot saved and moved to channel' : 'Bot settings saved', 'info');
  } catch (err: any) {
    editBotError.value = err?.response?.data?.error || 'Failed to update bot settings.';
  }
}

async function toggleBot(botId: string, connected: boolean) {
  try {
    if (connected) await axios.post(`/api/bot/${botId}/stop`);
    else await axios.post(`/api/bot/${botId}/start`);
    await store.fetchBots();
  } catch (err: any) {
    store.notify(err?.response?.data?.error || 'Failed to toggle bot connection', 'error');
  }
}

// Playback defaults
const idleTimeout = ref(0);
const autoPauseOnEmpty = ref(false);
const voiceDuckingEnabled = ref(false);
const voiceDuckingVolumePercent = ref(30);
const voiceDuckingLoaded = ref(false);
const voiceDuckingSaving = ref(false);
const voiceDuckingControlsDisabled = computed(() => !voiceDuckingLoaded.value || voiceDuckingSaving.value);
const voiceDuckingMessage = ref('');
const voiceDuckingMessageTone = ref<'ok' | 'warn'>('ok');
let savedVoiceDucking = { enabled: false, volumePercent: 30 };
let voiceDuckingRequestRevision = 0;

const localAudioEnabled = ref(false);
const savedLocalAudio = ref<boolean | null>(null);
const localAudioSaving = ref(false);
const localAudioError = ref('');
const savedQueuesEnabled = ref(false);
const playKeepsQueue = ref(false);

function normalizeVoiceDuckingVolume(): number {
  const raw = voiceDuckingVolumePercent.value as number | string;
  const value = raw === '' ? Number.NaN : Number(raw);
  voiceDuckingVolumePercent.value = Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : savedVoiceDucking.volumePercent;
  return voiceDuckingVolumePercent.value;
}

function applyVoiceDuckingConfig(config: unknown) {
  if (!config || typeof config !== 'object') return;
  const value = config as { enabled?: unknown; volumePercent?: unknown };
  voiceDuckingEnabled.value = typeof value.enabled === 'boolean' ? value.enabled : false;
  const percent = value.volumePercent;
  voiceDuckingVolumePercent.value =
    typeof percent === 'number' && Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 30;
  savedVoiceDucking = { enabled: voiceDuckingEnabled.value, volumePercent: voiceDuckingVolumePercent.value };
}

async function saveIdleTimeout() {
  try {
    await axios.post('/api/bot/settings', { idleTimeoutMinutes: idleTimeout.value });
    store.notify('Idle timeout saved', 'info');
  } catch {
    store.notify('Failed to save idle timeout', 'error');
  }
}

async function toggleAutoPause() {
  autoPauseOnEmpty.value = !autoPauseOnEmpty.value;
  try {
    await axios.post('/api/bot/settings', { autoPauseOnEmpty: autoPauseOnEmpty.value });
  } catch {
    autoPauseOnEmpty.value = !autoPauseOnEmpty.value;
  }
}

function toggleVoiceDucking() {
  voiceDuckingEnabled.value = !voiceDuckingEnabled.value;
  void saveVoiceDucking();
}

async function saveVoiceDucking() {
  if (!voiceDuckingLoaded.value || voiceDuckingSaving.value) return;
  voiceDuckingSaving.value = true;
  voiceDuckingRequestRevision++;
  voiceDuckingMessage.value = '';
  const submitted = { enabled: voiceDuckingEnabled.value, volumePercent: normalizeVoiceDuckingVolume() };
  try {
    const res = await axios.post('/api/bot/settings', { voiceDucking: submitted });
    applyVoiceDuckingConfig(res.data?.voiceDucking ?? submitted);
    voiceDuckingMessageTone.value = 'ok';
    voiceDuckingMessage.value = 'Saved.';
  } catch {
    applyVoiceDuckingConfig(savedVoiceDucking);
    voiceDuckingMessageTone.value = 'warn';
    voiceDuckingMessage.value = 'Failed to save voice ducking settings.';
  } finally {
    voiceDuckingSaving.value = false;
  }
}

async function toggleLocalAudio() {
  const previous = savedLocalAudio.value;
  if (previous === null || localAudioSaving.value) return;
  localAudioEnabled.value = !localAudioEnabled.value;
  localAudioSaving.value = true;
  localAudioError.value = '';
  try {
    const res = await axios.post('/api/bot/settings', { localAudioEnabled: localAudioEnabled.value });
    if (typeof res.data?.localAudioEnabled !== 'boolean') throw new Error('Invalid response');
    savedLocalAudio.value = localAudioEnabled.value = res.data.localAudioEnabled;
    void store.fetchProviders();
  } catch {
    localAudioEnabled.value = previous;
    localAudioError.value = 'Failed to save local audio setting.';
  } finally {
    localAudioSaving.value = false;
  }
}

async function toggleSavedQueues() {
  savedQueuesEnabled.value = !savedQueuesEnabled.value;
  try {
    const res = await axios.post('/api/bot/settings', { savedQueuesEnabled: savedQueuesEnabled.value });
    savedQueuesEnabled.value = res.data.savedQueuesEnabled ?? savedQueuesEnabled.value;
    store.savedQueuesEnabled = savedQueuesEnabled.value;
    if (savedQueuesEnabled.value) void store.fetchSavedQueuesCount();
  } catch {
    savedQueuesEnabled.value = !savedQueuesEnabled.value;
  }
}

async function togglePlayKeepsQueue() {
  playKeepsQueue.value = !playKeepsQueue.value;
  try {
    const res = await axios.post('/api/bot/settings', { playKeepsQueue: playKeepsQueue.value });
    playKeepsQueue.value = res.data.playKeepsQueue ?? playKeepsQueue.value;
  } catch {
    playKeepsQueue.value = !playKeepsQueue.value;
  }
}

// Admin server group chips
const adminGroupIds = ref<number[]>([]);
const newAdminGroupInput = ref('');
const adminGroupsSaving = ref(false);

function applyAdminGroupsFromServer(groups: unknown) {
  if (Array.isArray(groups)) {
    adminGroupIds.value = [...new Set(groups.filter((g): g is number => typeof g === 'number' && Number.isInteger(g) && g >= 0))];
  }
}

function addAdminGroup() {
  const n = Number(newAdminGroupInput.value);
  if (!newAdminGroupInput.value.toString().trim() || !Number.isInteger(n) || n < 0) return;
  if (!adminGroupIds.value.includes(n)) adminGroupIds.value.push(n);
  newAdminGroupInput.value = '';
}

function removeAdminGroup(id: number) {
  adminGroupIds.value = adminGroupIds.value.filter((g) => g !== id);
}

async function saveAdminGroups() {
  adminGroupsSaving.value = true;
  try {
    const res = await axios.post('/api/bot/settings', { adminGroups: [...adminGroupIds.value] });
    applyAdminGroupsFromServer(res.data?.adminGroups);
    store.notify('Admin groups saved', 'info');
  } catch {
    store.notify('Failed to save admin groups', 'error');
  } finally {
    adminGroupsSaving.value = false;
  }
}

// Guest mode
const GUEST_FLAGS: { token: string; label: string }[] = [
  { token: 'addToQueue', label: 'Add to queue' },
  { token: 'uploadLocalAudio', label: 'Upload local audio' },
  { token: 'playNext', label: 'Play next' },
  { token: 'playNow', label: 'Play now (keep queue)' },
  { token: 'skip', label: 'Skip track' },
  { token: 'transport', label: 'Pause / Seek / Volume' },
  { token: 'removeClear', label: 'Remove / Clear queue' },
  { token: 'playMode', label: 'Change play mode' },
  { token: 'playCollection', label: 'Play playlist / album' },
];
const guestMode = reactive<{ enabled: boolean; botsAll: boolean; selectedBotIds: string[]; permissions: Record<string, boolean> }>({
  enabled: false,
  botsAll: true,
  selectedBotIds: [],
  permissions: {
    addToQueue: true,
    uploadLocalAudio: false,
    playNext: false,
    playNow: false,
    skip: false,
    transport: false,
    removeClear: false,
    playMode: false,
    playCollection: false,
  },
});
const guestLoaded = ref(false);
const guestSaving = ref(false);
const guestControlsDisabled = computed(() => !guestLoaded.value || guestSaving.value);
const guestMessage = ref<{ text: string; tone: 'ok' | 'warn' | 'info' } | null>(null);
let guestRevision = 0;

watch(
  guestMode,
  () => {
    if (!guestLoaded.value) return;
    guestRevision++;
    guestMessage.value = { tone: 'info', text: 'Unsaved guest changes' };
  },
  { flush: 'sync' },
);

function applyGuestModeFromServer(gm: any): boolean {
  if (
    typeof gm?.enabled !== 'boolean' ||
    !(gm.bots === 'all' || (Array.isArray(gm.bots) && gm.bots.every((id: unknown) => typeof id === 'string'))) ||
    !gm.permissions ||
    typeof gm.permissions !== 'object' ||
    Array.isArray(gm.permissions)
  ) {
    return false;
  }
  guestMode.enabled = gm.enabled;
  guestMode.botsAll = gm.bots === 'all';
  guestMode.selectedBotIds = Array.isArray(gm.bots) ? [...gm.bots] : [];
  for (const f of GUEST_FLAGS) guestMode.permissions[f.token] = gm.permissions[f.token] === true;
  return true;
}

function toggleGuestBot(id: string, checked: boolean) {
  const has = guestMode.selectedBotIds.includes(id);
  if (checked && !has) guestMode.selectedBotIds.push(id);
  else if (!checked && has) guestMode.selectedBotIds = guestMode.selectedBotIds.filter((b) => b !== id);
}

async function saveGuestMode() {
  if (!session.isAdmin.value || guestControlsDisabled.value) return;
  const revision = guestRevision;
  guestSaving.value = true;
  guestMessage.value = null;
  try {
    const res = await axios.post('/api/bot/settings', {
      guestMode: {
        enabled: guestMode.enabled,
        bots: guestMode.botsAll ? 'all' : [...guestMode.selectedBotIds],
        permissions: { ...guestMode.permissions },
      },
    });
    if (revision !== guestRevision) return;
    if (!applyGuestModeFromServer(res.data?.guestMode)) throw new Error('Invalid response');
    guestMessage.value = { tone: 'ok', text: 'Guest settings saved.' };
  } catch {
    guestMessage.value = { tone: 'warn', text: 'Failed to save guest settings.' };
  } finally {
    guestSaving.value = false;
  }
}

// Bot Profile (TeamSpeak Presence)
interface ProfileConfig {
  avatarEnabled: boolean;
  descriptionEnabled: boolean;
  nicknameEnabled: boolean;
  awayStatusEnabled: boolean;
  channelDescEnabled: boolean;
  nowPlayingMsgEnabled: boolean;
}
const PROFILE_TOGGLES: ReadonlyArray<{ key: keyof ProfileConfig; label: string; hint: string; warning: string | null }> = [
  { key: 'avatarEnabled', label: 'Sync avatar', hint: 'Use current track cover art as bot avatar', warning: null },
  { key: 'descriptionEnabled', label: 'Sync description', hint: 'Show current track in bot client description', warning: null },
  { key: 'nicknameEnabled', label: 'Sync nickname', hint: 'Update bot nickname with current track title', warning: null },
  { key: 'awayStatusEnabled', label: 'Away status when idle', hint: 'Mark bot as Away when playback stops', warning: null },
  { key: 'channelDescEnabled', label: 'Update channel description', hint: 'Write Now Playing info into channel description', warning: 'Channel sound' },
  { key: 'nowPlayingMsgEnabled', label: 'Announce now playing', hint: 'Send channel chat message on track change', warning: 'Message sound' },
];
const profileConfigs = reactive<Record<string, ProfileConfig>>({});
const profileLoadError = reactive<Record<string, string | null>>({});

function onProfileDisclosureToggle(botId: string, event: Event) {
  if ((event.target as HTMLDetailsElement).open) void loadProfileConfig(botId);
}

async function loadProfileConfig(botId: string) {
  if (profileConfigs[botId]) return;
  profileLoadError[botId] = null;
  try {
    const res = await axios.get(`/api/player/${botId}/profile`);
    if (!res.data || typeof res.data.avatarEnabled !== 'boolean') {
      profileLoadError[botId] = 'Unexpected response format';
      return;
    }
    profileConfigs[botId] = res.data;
  } catch (err: any) {
    profileLoadError[botId] = err?.response?.status === 404 ? 'Bot is not loaded' : 'Failed to load presence settings';
  }
}

async function updateProfile(botId: string, key: keyof ProfileConfig, value: boolean) {
  const cfg = profileConfigs[botId];
  if (!cfg) return;
  const prev = cfg[key];
  cfg[key] = value;
  try {
    const res = await axios.put(`/api/player/${botId}/profile`, { [key]: value });
    profileConfigs[botId] = res.data;
  } catch {
    cfg[key] = prev;
  }
}

// Global settings load
async function loadGlobalSettings() {
  const rev = voiceDuckingRequestRevision;
  try {
    const res = await axios.get('/api/bot/settings');
    if (typeof res.data.commandPrefix === 'string') commandPrefix.value = res.data.commandPrefix;
    webBindForm.webHost = res.data.webHost ?? '127.0.0.1';
    webBindForm.webPort = res.data.webPort ?? 19300;
    applyProxyFromServer(res.data.proxy);
    idleTimeout.value = res.data.idleTimeoutMinutes ?? 0;
    autoPauseOnEmpty.value = res.data.autoPauseOnEmpty ?? false;
    if (rev === voiceDuckingRequestRevision) {
      applyVoiceDuckingConfig(res.data.voiceDucking ?? { enabled: false, volumePercent: 30 });
      voiceDuckingLoaded.value = true;
    }
    if (savedLocalAudio.value === null && typeof res.data.localAudioEnabled === 'boolean') {
      savedLocalAudio.value = localAudioEnabled.value = res.data.localAudioEnabled;
    }
    savedQueuesEnabled.value = res.data.savedQueuesEnabled ?? false;
    playKeepsQueue.value = res.data.playKeepsQueue ?? false;
    store.savedQueuesEnabled = savedQueuesEnabled.value;
    if (!guestLoaded.value) guestLoaded.value = applyGuestModeFromServer(res.data.guestMode);
    applyAdminGroupsFromServer(res.data.adminGroups);
    applyJellyfinConfig(res.data.jellyfin);
    if (Array.isArray(res.data.enabledProviders)) {
      enabledProviders.value = res.data.enabledProviders;
      jellyfinEnabledForm.value = res.data.enabledProviders.includes('jellyfin');
      enabledProvidersLoaded.value = true;
    }
    applySubsonicConfig(res.data.subsonic, Array.isArray(res.data.enabledProviders) && res.data.enabledProviders.includes('subsonic'));
    subsonicLoadFailed.value = !subsonicLoaded.value;
    defaultPlatformForm.value = res.data.defaultPlatform ?? '';
  } catch {
    if (!subsonicLoaded.value) subsonicLoadFailed.value = true;
  }
}

// Appearance Accent
const accentSaving = ref(false);
const accentSaveError = ref('');
const guestSavedAccent = ref(readGuestAccent());
const accentDirty = computed(
  () => store.accentColor !== (session.isGuest.value ? guestSavedAccent.value : session.currentUser.value?.accentColor ?? DEFAULT_ACCENT),
);

function chooseAccent(color: string) {
  store.setAccentColor(color);
  accentSaveError.value = '';
}

async function saveAccent() {
  if (accentSaving.value) return;
  const color = store.accentColor;
  chooseAccent(color);
  accentSaving.value = true;
  accentSaveError.value = '';
  try {
    if (session.isGuest.value) {
      store.saveGuestAccentColor();
      guestSavedAccent.value = color;
    } else {
      await session.saveAccentColor(color);
    }
    store.notify('Accent color saved', 'info');
  } catch (error) {
    accentSaveError.value = (error as Error).message;
  } finally {
    accentSaving.value = false;
  }
}

// Own Password
const ownPw = reactive({ old: '', new: '', confirm: '' });
const ownPwError = ref('');
const ownPwSuccess = ref('');
const changingOwnPw = ref(false);

async function onChangeOwnPassword() {
  ownPwError.value = '';
  ownPwSuccess.value = '';
  if (ownPw.new !== ownPw.confirm) {
    ownPwError.value = 'New passwords do not match';
    return;
  }
  changingOwnPw.value = true;
  try {
    const res = await fetch('/api/session/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword: ownPw.old, newPassword: ownPw.new }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    ownPw.old = ownPw.new = ownPw.confirm = '';
    ownPwSuccess.value = 'Password updated.';
  } catch (e) {
    ownPwError.value = (e as Error).message;
  } finally {
    changingOwnPw.value = false;
  }
}

// Users, Permissions, API Keys, Audit
interface UserListEntry { id: string; username: string; createdAt: number; role: 'admin' | 'member' }
const userList = ref<UserListEntry[]>([]);
const userMutationError = ref('');
const newUser = reactive({ username: '', password: '', role: 'member' as 'admin' | 'member' });
const creatingUser = ref(false);
const resetTarget = ref<UserListEntry | null>(null);
const resetPassword = ref('');
const resetError = ref('');
const resettingPw = ref(false);
const changingRoleId = ref<string | null>(null);

function isLastAdmin(u: UserListEntry): boolean {
  return u.role === 'admin' && userList.value.filter((x) => x.role === 'admin').length <= 1;
}

async function loadUsers() {
  try {
    const res = await fetch('/api/users');
    if (res.ok) userList.value = (await res.json()).users ?? [];
  } catch { /* ignore */ }
}

async function onCreateUser() {
  userMutationError.value = '';
  creatingUser.value = true;
  try {
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newUser),
    });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    newUser.username = newUser.password = '';
    newUser.role = 'member';
    await loadUsers();
  } catch (e) {
    userMutationError.value = (e as Error).message;
  } finally {
    creatingUser.value = false;
  }
}

async function onToggleRole(u: UserListEntry) {
  const newRole = u.role === 'admin' ? 'member' : 'admin';
  if (!confirm(`Change ${u.username}'s role to ${newRole === 'admin' ? 'Admin' : 'Member'}?`)) return;
  changingRoleId.value = u.id;
  try {
    const res = await fetch(`/api/users/${u.id}/role`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: newRole }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    await loadUsers();
  } catch (e) {
    userMutationError.value = (e as Error).message;
  } finally {
    changingRoleId.value = null;
  }
}

async function onDeleteUser(u: UserListEntry) {
  if (!confirm(`Delete user "${u.username}"?`)) return;
  try {
    const res = await fetch(`/api/users/${u.id}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    await loadUsers();
  } catch (e) {
    userMutationError.value = (e as Error).message;
  }
}

function openResetPassword(u: UserListEntry) {
  resetTarget.value = u;
  resetPassword.value = '';
  resetError.value = '';
}

async function onConfirmReset() {
  if (!resetTarget.value || resetPassword.value.length < 8) {
    resetError.value = 'Password must be at least 8 characters';
    return;
  }
  resettingPw.value = true;
  resetError.value = '';
  try {
    const res = await fetch(`/api/users/${resetTarget.value.id}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: resetPassword.value }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    resetTarget.value = null;
    store.notify('Password reset', 'info');
  } catch (e) {
    resetError.value = (e as Error).message;
  } finally {
    resettingPw.value = false;
  }
}

const CAPABILITIES = [
  { token: 'player.control', label: 'Playback control' },
  { token: 'player.queue', label: 'Queue management' },
  { token: 'bot.manage', label: 'Bot management' },
  { token: 'platform.auth', label: 'Source credentials' },
  { token: 'quality', label: 'Audio quality' },
];
const permEditingId = ref<string | null>(null);
const djEditingId = ref<string | null>(null);
const permLoading = ref(false);
const permSaving = ref(false);
const permError = ref('');
const permDraft = reactive<{ capabilities: string[]; botsAll: boolean; selectedBotIds: string[] }>({
  capabilities: [],
  botsAll: true,
  selectedBotIds: [],
});

async function onTogglePermEditor(u: UserListEntry) {
  if (permEditingId.value === u.id) {
    permEditingId.value = null;
    return;
  }
  permEditingId.value = u.id;
  permLoading.value = true;
  permError.value = '';
  try {
    const res = await fetch(`/api/users/${u.id}/permissions`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    permDraft.capabilities = Array.isArray(body.capabilities) ? [...body.capabilities] : [];
    permDraft.botsAll = body.bots === 'all';
    permDraft.selectedBotIds = Array.isArray(body.bots) ? [...body.bots] : [];
  } catch (e) {
    permError.value = (e as Error).message;
  } finally {
    permLoading.value = false;
  }
}

function toggleCapability(token: string, checked: boolean) {
  const has = permDraft.capabilities.includes(token);
  if (checked && !has) permDraft.capabilities.push(token);
  else if (!checked && has) permDraft.capabilities = permDraft.capabilities.filter((t) => t !== token);
}

function toggleBotSelection(id: string, checked: boolean) {
  const has = permDraft.selectedBotIds.includes(id);
  if (checked && !has) permDraft.selectedBotIds.push(id);
  else if (!checked && has) permDraft.selectedBotIds = permDraft.selectedBotIds.filter((b) => b !== id);
}

async function onSavePermissions(u: UserListEntry) {
  permSaving.value = true;
  permError.value = '';
  try {
    const res = await fetch(`/api/users/${u.id}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        capabilities: [...permDraft.capabilities],
        bots: permDraft.botsAll ? 'all' : [...permDraft.selectedBotIds],
      }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    permEditingId.value = null;
    store.notify('Permissions updated', 'info');
  } catch (e) {
    permError.value = (e as Error).message;
  } finally {
    permSaving.value = false;
  }
}

// API Keys
interface ApiKeyEntry { id: string; name: string; keyPrefix: string; createdAt: number; lastUsedAt: number | null }
const apiKeyList = ref<ApiKeyEntry[]>([]);
const apiKeyMutationError = ref('');
const newApiKeyName = ref('');
const creatingApiKey = ref(false);
const createdKey = ref<{ key: ApiKeyEntry; rawKey: string } | null>(null);
const keyCopied = ref(false);

async function loadApiKeys() {
  try {
    const res = await fetch('/api/keys');
    if (res.ok) apiKeyList.value = (await res.json()).keys ?? [];
  } catch { /* ignore */ }
}

async function onCreateApiKey() {
  const name = newApiKeyName.value.trim();
  if (!name) return;
  apiKeyMutationError.value = '';
  creatingApiKey.value = true;
  try {
    const res = await fetch('/api/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    createdKey.value = body;
    keyCopied.value = false;
    newApiKeyName.value = '';
    await loadApiKeys();
  } catch (e) {
    apiKeyMutationError.value = (e as Error).message;
  } finally {
    creatingApiKey.value = false;
  }
}

async function onRevokeApiKey(k: ApiKeyEntry) {
  if (!confirm(`Revoke API key "${k.name}"?`)) return;
  try {
    const res = await fetch(`/api/keys/${k.id}`, { method: 'DELETE' });
    if (res.ok) await loadApiKeys();
  } catch { /* ignore */ }
}

async function copyCreatedKey() {
  if (!createdKey.value) return;
  try {
    await navigator.clipboard.writeText(createdKey.value.rawKey);
    keyCopied.value = true;
  } catch { /* ignore */ }
}

// Audit
interface AuditEntry { id: number; timestamp: number; actorUsername: string | null; targetUserId: string | null; targetUsername: string | null; action: string }
const auditEntries = ref<AuditEntry[]>([]);
const auditLoadError = ref('');
const auditLoading = ref(false);

function onAuditDisclosureToggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open && auditEntries.value.length === 0) void loadAudit();
}

async function loadAudit() {
  auditLoadError.value = '';
  auditLoading.value = true;
  try {
    const res = await fetch('/api/audit?limit=100');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    auditEntries.value = (await res.json()).entries ?? [];
  } catch (e) {
    auditLoadError.value = (e as Error).message;
  } finally {
    auditLoading.value = false;
  }
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDateTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function describeAction(e: AuditEntry): string {
  const target = e.targetUsername ?? e.targetUserId ?? '—';
  const map: Record<string, string> = {
    'admin.first_created': `Created initial admin ${target}`,
    'user.created': `Created user ${target}`,
    'user.deleted': `Deleted user ${target}`,
    'user.password_reset': `Reset password for ${target}`,
    'user.password_changed': 'Changed own password',
    'user.role_changed': `Changed role for ${target}`,
    'user.permissions_changed': `Updated permissions for ${target}`,
    'user.dj_granted': `Granted temporary DJ to ${target}`,
    'user.dj_revoked': `Revoked temporary DJ from ${target}`,
    'api_key.created': `${target} created an API key`,
    'api_key.deleted': `${target} revoked an API key`,
  };
  return map[e.action] ?? `${e.action} → ${target}`;
}

onMounted(() => {
  if (session.isGuest.value) return;
  void store.fetchBots();
  void checkAuthStatus();
  void loadQuality();
  void loadGlobalSettings();
  void loadApiKeys();
  if (session.isAdmin.value) void loadUsers();
});
</script>

<style lang="scss" scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.mobile-signout-btn {
  display: none;
}

.settings-wrap {
  display: grid;
  grid-template-columns: 184px minmax(0, 720px);
  gap: 28px;
  align-items: start;
}

.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: sticky;
  top: 0;
}

.s-nav-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 10px;
  border-radius: var(--r-md);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  text-align: start;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);

  &:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  &.active {
    background: var(--bg-active);
    color: var(--text-primary);

    .s-nav-ico {
      color: var(--text-primary);
    }
  }
}

.s-nav-ico {
  font-size: 17px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.settings-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
  outline: none;
}

.s-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-lg);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.s-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.s-card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0;
}

.s-card-desc {
  font-size: 12px;
  color: var(--text-muted);
  margin: 2px 0 0;
}

.bot-head-left {
  min-width: 0;
}

.bot-head-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.danger-ico:hover:not(:disabled) {
  color: var(--danger);
  background: var(--danger-soft);
}

.s-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.s-grid-3 {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr) 96px;
  gap: 12px;
}

.s-grid-3-equal {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.s-divider {
  height: 1px;
  background: var(--border-subtle);
  border: 0;
  margin: 0;
}

details.s-disclosure {
  border-top: 1px solid var(--border-subtle);
  padding-top: 12px;

  > summary {
    list-style: none;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
    cursor: pointer;
    user-select: none;

    &::-webkit-details-marker {
      display: none;
    }

    &:hover {
      color: var(--text-primary);
    }

    .chev {
      font-size: 16px;
      transition: transform var(--dur-fast) var(--ease-out);
    }
  }

  &[open] > summary .chev {
    transform: rotate(180deg);
  }
}

.add-bot-card,
.bind-card {
  > summary {
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
    user-select: none;
    font-size: 13px;
    font-weight: 500;
    color: var(--text-primary);

    &::-webkit-details-marker {
      display: none;
    }

    .chev {
      font-size: 18px;
      color: var(--text-muted);
      transition: transform var(--dur-fast) var(--ease-out);
    }
  }

  &[open] > summary .chev {
    transform: rotate(180deg);
  }
}

.add-bot-summary-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.add-bot-ico {
  font-size: 18px;
  color: var(--accent-ink);
}

.summary-status {
  font-size: 11px;
  color: var(--text-muted);
  font-weight: 400;
}

.disclosure-body {
  padding-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.room-disclosure-wrap {
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}

.toggle-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.with-dot {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.bridge-row {
  opacity: 0.92;
}

.warn-chip {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--warning-soft);
  color: var(--warning);
  margin-inline-start: 6px;
}

.inline-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.inline-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.compact-select {
  width: 190px;
}

.compact-num {
  width: 84px;
}

.compact-prefix {
  width: 72px;
  text-align: center;
}

.ducking-panel {
  padding: 12px;
  border-radius: var(--r-md);
  background: var(--bg-rail);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ducking-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.duck-range {
  flex: 1;
  accent-color: var(--accent);
}

.seg-inline {
  display: inline-flex;
  padding: 3px;
  border-radius: var(--r-md);
  background: var(--bg-rail);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.seg-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: var(--r-sm);
  font-size: 12px;
  color: var(--text-secondary);

  &.active {
    background: var(--bg-surface);
    color: var(--text-primary);
  }
}

.secret-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-elevated);
  color: var(--text-muted);

  &.set {
    background: var(--online-soft);
    color: var(--online);
  }
}

.clean-fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.quality-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.q-pill {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  padding: 6px 10px;
  border-radius: var(--r-md);
  background: var(--bg-rail);
  border: 1px solid var(--border-default);
  font-size: 12px;
  color: var(--text-secondary);

  strong {
    color: var(--text-primary);
    font-weight: 500;
  }

  span {
    font-size: 10px;
    color: var(--text-muted);
  }

  &.active {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
}

.card-foot-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.feedback-line {
  font-size: 12px;
  margin: 0;
  color: var(--text-secondary);

  &.ok {
    color: var(--online);
  }

  &.warn {
    color: var(--danger);
  }
}

.restart-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--warning-soft);
  color: var(--warning);
  font-size: 12px;
}

.chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 6px 0 10px;
  border-radius: var(--r-full);
  background: var(--bg-rail);
  border: 1px solid var(--border-default);
  font-size: 12px;
  color: var(--text-primary);

  button {
    width: 18px;
    height: 18px;
    border-radius: var(--r-full);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);

    &:hover {
      color: var(--danger);
      background: var(--danger-soft);
    }
  }
}

.check-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 8px 12px;
}

.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  accent-color: var(--accent);
}

.user-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.user-card {
  padding: 12px;
  border-radius: var(--r-md);
  background: var(--bg-rail);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.user-card-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.api-key-row {
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--bg-rail);
  border: 1px solid var(--border-subtle);
}

.user-card-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}

.role-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-elevated);
  color: var(--text-secondary);

  &.admin {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
}

.self-tag {
  font-size: 10px;
  color: var(--text-muted);
}

.user-card-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.perm-box {
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.add-user-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 110px auto;
  gap: 8px;
  align-items: center;
}

.audit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.audit-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 260px;
  overflow-y: auto;
}

.audit-row {
  display: grid;
  grid-template-columns: 124px 96px minmax(0, 1fr);
  gap: 10px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--bg-rail);
  font-size: 12px;
}

.audit-time {
  color: var(--text-muted);
}

.audit-actor {
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audit-action {
  color: var(--text-primary);
}

.theme-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.theme-card {
  border-radius: var(--r-lg);
  border: 1px solid var(--border-default);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  text-align: start;
  background: var(--bg-rail);
  transition: border-color var(--dur-fast) var(--ease-out);

  &.active {
    border-color: var(--accent);
  }
}

.theme-preview {
  height: 58px;
  border-radius: var(--r-sm);
  border: 1px solid rgba(127, 127, 127, 0.16);
  display: grid;
  grid-template-columns: 28% 1fr;
  overflow: hidden;
}

.theme-card-label {
  font-size: 13px;
  font-weight: 500;
}

.accent-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.accent-opt {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--r-full);
  background: var(--bg-rail);
  border: 1px solid var(--border-default);
  font-size: 12px;
  color: var(--text-secondary);

  &.active {
    border-color: var(--accent);
    color: var(--text-primary);
  }
}

.accent-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--r-full);
}

.accent-custom-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.text-link {
  font-size: 12px;
  color: var(--accent-ink);
  margin-inline-start: 6px;
}

// Modals
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: var(--scrim);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 160;
  padding: 16px;
}

.modal-box {
  width: 100%;
  max-width: 560px;
  max-height: 88vh;
  overflow-y: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-pop);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;

  &.modal-sm {
    max-width: 420px;
  }
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.modal-title {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
}

.modal-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 6px;
}

.apikey-raw-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.apikey-raw {
  flex: 1;
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: var(--bg-rail);
  border: 1px solid var(--border-default);
  font-size: 12px;
  overflow-x: auto;
}

@media (max-width: 1180px) {
  .settings-wrap {
    grid-template-columns: 1fr;
    gap: 16px;
  }

  .settings-nav {
    flex-direction: row;
    overflow-x: auto;
    position: static;
    padding-bottom: 4px;
  }
}

@media (max-width: 768px) {
  .mobile-signout-btn {
    display: inline-flex;
  }

  .s-grid-2,
  .s-grid-3,
  .s-grid-3-equal,
  .theme-cards,
  .add-user-row {
    grid-template-columns: 1fr;
  }

  .audit-row {
    grid-template-columns: 1fr;
    gap: 2px;
  }
}
</style>
