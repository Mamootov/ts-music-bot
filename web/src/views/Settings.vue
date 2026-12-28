<template>
  <div class="settings-page">
    <button class="back-btn" @click="$router.back()">
      <Icon icon="mdi:arrow-left" />
      Back
    </button>
    <header class="settings-header">
      <div class="settings-eyebrow">Preferences &amp; Administration</div>
      <h1 class="page-title">Settings</h1>
      <p class="settings-intro">Configure bot instances, TeamSpeak poke allow-lists, proxy routing, audio sources, and WebUI preferences.</p>
    </header>

    <div class="settings-layout">
      <aside class="settings-sidebar">
        <div class="settings-nav-label">Categories</div>
        <nav class="settings-nav" aria-label="Settings categories">
          <button
            v-for="category in visibleCategories"
            :key="category.id"
            type="button"
            class="settings-nav-item"
            :class="{ active: activeCategory === category.id }"
            :aria-current="activeCategory === category.id ? 'page' : undefined"
            aria-controls="settings-content"
            @click="selectCategory(category.id)"
          >
            <Icon :icon="category.icon" class="settings-nav-icon" aria-hidden="true" />
            <span class="settings-nav-copy">
              <span class="settings-nav-title">{{ category.title }}</span>
              <span class="settings-nav-description">{{ category.summary }}</span>
            </span>
            <Icon icon="mdi:chevron-right" class="settings-nav-arrow" aria-hidden="true" />
          </button>
        </nav>
      </aside>

      <div id="settings-content" class="settings-content" aria-labelledby="category-title">
        <header ref="categoryHeader" class="category-header" tabindex="-1">
          <span class="category-icon"><Icon :icon="currentCategory.icon" aria-hidden="true" /></span>
          <div>
            <h2 id="category-title">{{ currentCategory.title }}</h2>
            <p>{{ currentCategory.description }}</p>
          </div>
        </header>

        <!-- Appearance -->
        <section class="settings-section" v-show="activeCategory === 'appearance'">
          <h2 class="section-title">Appearance</h2>
          <div class="setting-row">
            <div class="setting-label">
              <Icon icon="mdi:theme-light-dark" class="setting-icon" />
              Theme Mode
            </div>
            <div class="theme-options" role="group" aria-label="Theme mode">
              <button class="theme-toggle" :aria-pressed="store.themePreference === 'system'" @click="store.setThemePreference('system')"><Icon icon="mdi:monitor" />System</button>
              <button class="theme-toggle" :aria-pressed="store.themePreference === 'dark'" @click="store.setThemePreference('dark')"><Icon icon="mdi:weather-night" />Dark</button>
              <button class="theme-toggle" :aria-pressed="store.themePreference === 'light'" @click="store.setThemePreference('light')"><Icon icon="mdi:weather-sunny" />Light</button>
            </div>
          </div>
          <div class="accent-setting">
            <h3 class="accent-title"><Icon icon="mdi:palette-outline" aria-hidden="true" />Accent Color</h3>
            <p class="accent-hint">Choose an accent color for buttons, active states, and progress indicators.</p>
            <div class="accent-presets" role="group" aria-label="Preset accent colors">
              <button
                v-for="preset in ACCENT_PRESETS"
                :key="preset.color"
                type="button"
                class="accent-preset"
                :class="{ selected: store.accentColor === preset.color }"
                :aria-pressed="store.accentColor === preset.color"
                :aria-label="preset.name"
                @click="chooseAccent(preset.color)"
              >
                <span class="accent-swatch" :style="{ background: preset.color, color: accentTokens(preset.color)['--color-on-primary'] }">
                  <Icon v-if="store.accentColor === preset.color" icon="mdi:check" aria-hidden="true" />
                </span>
                <span>{{ preset.name }}</span>
              </button>
            </div>
            <div class="accent-custom">
              <AccentColorPicker :model-value="store.accentColor" @update:model-value="chooseAccent" />
              <button type="button" class="accent-reset" @click="chooseAccent(DEFAULT_ACCENT)">Reset to default</button>
            </div>
            <div class="accent-save-row">
              <button type="button" class="btn-primary" :disabled="accentSaving || !accentDirty" @click="saveAccent">{{ accentSaving ? 'Saving...' : 'Save' }}</button>
              <span>{{ accentDirty ? 'Unsaved changes' : 'Saved' }}</span>
            </div>
            <p v-if="accentSaveError" class="accent-feedback invalid" aria-live="polite">{{ accentSaveError }}</p>
          </div>
        </section>

        <!-- Account -->
        <section v-if="!session.isGuest.value" class="settings-section" v-show="activeCategory === 'account'">
          <h2 class="section-title">Account</h2>
          <div class="account-info-card">
            <div class="account-row">
              <span class="account-label">Username</span>
              <span class="account-value">{{ session.currentUser.value?.username ?? '—' }}</span>
            </div>
            <div class="account-row">
              <span class="account-label">Role</span>
              <span class="account-value">
                <span class="user-role-badge" :class="`role-${session.currentUser.value?.role}`">
                  {{ session.currentUser.value?.role === 'admin' ? 'Admin' : 'Member' }}
                </span>
              </span>
            </div>
          </div>
          <form class="change-pw-form" @submit.prevent="onChangeOwnPassword">
            <input v-model="ownPw.old" type="password" autocomplete="current-password" class="input" placeholder="Current password" required />
            <input v-model="ownPw.new" type="password" autocomplete="new-password" minlength="8" class="input" placeholder="New password (min. 8 characters)" required />
            <input v-model="ownPw.confirm" type="password" autocomplete="new-password" minlength="8" class="input" placeholder="Confirm new password" required />
            <button class="btn-sm btn-primary" type="submit" :disabled="changingOwnPw">
              {{ changingOwnPw ? 'Updating...' : 'Change Password' }}
            </button>
          </form>
          <p v-if="ownPwError" class="user-error">{{ ownPwError }}</p>
          <p v-if="ownPwSuccess" class="user-success">{{ ownPwSuccess }}</p>
        </section>

        <!-- Bot Management -->
        <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'bots'">
          <h2 class="section-title">Bot Instances</h2>
          <div class="bot-list">
            <div v-for="bot in store.bots" :key="bot.id">
              <div class="bot-item">
                <div class="bot-info">
                  <div class="bot-name">{{ bot.name }}</div>
                  <div class="bot-status" :class="botStatusClass(bot)">
                    {{ botStatusText(bot) }}
                  </div>
                </div>
                <div class="bot-actions">
                  <button class="btn-sm" @click="toggleBot(bot.id, bot.connected)">
                    {{ bot.connected ? 'Disconnect' : 'Connect' }}
                  </button>
                  <button class="btn-sm btn-edit" title="Edit bot" @click="openEditBot(bot)">
                    <Icon icon="mdi:pencil" />
                  </button>
                  <button class="btn-sm btn-delete" title="Delete bot" @click="deleteBot(bot.id, bot.name)">
                    <Icon icon="mdi:delete" />
                  </button>
                </div>
              </div>
              <RoomControls :bot-id="bot.id" :name="bot.name" />
            </div>
          </div>

          <!-- Edit Bot Modal -->
          <div v-if="editingBot" class="edit-modal-overlay" @click.self="editingBot = null">
            <div class="edit-modal">
              <h3 class="modal-title">Edit Bot Instance</h3>
              <div class="form-group">
                <label>Display Name</label>
                <input v-model="editForm.name" class="input" />
              </div>
              <div class="form-group">
                <label>Server Address</label>
                <input v-model="editForm.serverAddress" class="input" placeholder="ts.example.com" />
              </div>
              <div class="form-row">
                <div class="form-group" style="flex:1">
                  <label>Voice Port</label>
                  <input v-model.number="editForm.serverPort" type="number" min="1" max="65535" class="input" />
                </div>
                <div class="form-group" style="flex:2">
                  <label>Bot Nickname</label>
                  <input v-model="editForm.nickname" class="input" />
                </div>
              </div>
              <div class="form-row">
                <div class="form-group" style="flex:1">
                  <label>Server Protocol</label>
                  <select v-model="editForm.serverProtocol" class="input">
                    <option value="">Auto-detect</option>
                    <option value="ts3">TS3</option>
                    <option value="ts6">TS6</option>
                  </select>
                </div>
                <div class="form-group" style="flex:1">
                  <label>
                    TS6 Query API Key (optional)
                    <span class="svc-secret-hint" :class="{ set: editHasTs6ApiKey }">
                      {{ editHasTs6ApiKey ? 'Set' : 'Not set' }}
                    </span>
                  </label>
                  <input
                    v-model="editForm.ts6ApiKey"
                    class="input"
                    type="password"
                    autocomplete="off"
                    :disabled="editForm.clearTs6ApiKey"
                    :placeholder="editHasTs6ApiKey ? 'Leave blank to keep existing key' : 'Optional TS6 query API key'"
                  />
                  <label v-if="editHasTs6ApiKey" class="proxy-clear-row">
                    <input v-model="editForm.clearTs6ApiKey" type="checkbox" />
                    Clear saved key
                  </label>
                </div>
              </div>
              <div class="form-group">
                <label>Default Channel Name (optional)</label>
                <input v-model="editForm.defaultChannel" :disabled="!!editForm.channelId" class="input" :class="{ disabled: !!editForm.channelId }" placeholder="Music" />
              </div>
              <div class="form-group">
                <label>Default Channel ID (optional)</label>
                <input v-model="editForm.channelId" :disabled="!!editForm.defaultChannel" class="input" :class="{ disabled: !!editForm.defaultChannel }" placeholder="e.g. 12" />
              </div>
              <div class="form-row">
                <div class="form-group" style="flex:1">
                  <label>
                    Channel Password (optional)
                    <span class="svc-secret-hint" :class="{ set: editHasChannelPassword }">
                      {{ editHasChannelPassword ? 'Set' : 'Not set' }}
                    </span>
                  </label>
                  <input
                    v-model="editForm.channelPassword"
                    class="input"
                    type="password"
                    autocomplete="new-password"
                    :disabled="editForm.clearChannelPassword"
                    :placeholder="editHasChannelPassword ? 'Leave blank to keep existing password' : 'If channel requires a password'"
                  />
                  <label v-if="editHasChannelPassword" class="proxy-clear-row">
                    <input v-model="editForm.clearChannelPassword" type="checkbox" />
                    Clear saved password
                  </label>
                </div>
                <div class="form-group" style="flex:1">
                  <label>
                    Server Password (optional)
                    <span class="svc-secret-hint" :class="{ set: editHasServerPassword }">
                      {{ editHasServerPassword ? 'Set' : 'Not set' }}
                    </span>
                  </label>
                  <input
                    v-model="editForm.serverPassword"
                    class="input"
                    type="password"
                    autocomplete="new-password"
                    :disabled="editForm.clearServerPassword"
                    :placeholder="editHasServerPassword ? 'Leave blank to keep existing password' : 'If server requires a password'"
                  />
                  <label v-if="editHasServerPassword" class="proxy-clear-row">
                    <input v-model="editForm.clearServerPassword" type="checkbox" />
                    Clear saved password
                  </label>
                </div>
              </div>
              <label class="profile-toggle behavior-toggle">
                <div class="profile-toggle-text">
                  <div class="profile-toggle-label">Auto-start on boot</div>
                  <div class="profile-toggle-hint">Automatically connect this bot when TSMusicBot starts.</div>
                </div>
                <input v-model="editForm.autoStart" type="checkbox" class="profile-toggle-switch" />
              </label>
              <div class="form-group">
                <label>Allowed Server Groups (Poke)</label>
                <input v-model="editForm.allowedGroupsText" class="input" placeholder="Comma-separated IDs, e.g. 6, 12" />
                <p class="create-field-hint">Merged with global Admin Groups for poke commands. Applies live without reconnecting.</p>
              </div>
              <div class="form-group">
                <label>Allowed Users (TeamSpeak Client UIDs for Poke)</label>
                <textarea v-model="editForm.allowedUsersText" class="textarea" rows="2" placeholder="One UID per line or comma-separated" />
                <p class="create-field-hint">Poke commands fail closed when both allowed groups and allowed users are empty. Applies live without reconnecting.</p>
              </div>
              <div class="form-group">
                <label>Custom Avatar</label>
                <CustomAvatarRow :bot-id="editingBot" />
              </div>
              <p v-if="editBotError" class="user-error">{{ editBotError }}</p>
              <div class="modal-actions">
                <button class="btn-secondary" @click="editingBot = null">Cancel</button>
                <button class="btn-primary" @click="saveEditBot">Save (reconnect for connection changes)</button>
              </div>
            </div>
          </div>

          <!-- Create Bot -->
          <div class="create-bot">
            <h3 class="subsection-title">Create New Bot Instance</h3>
            <div class="create-instance-layout">
              <aside class="create-instance-avatar">
                <div class="create-avatar-title">Custom Avatar <span>Optional</span></div>
                <AvatarUpload v-model="newBotAvatar" />
              </aside>
              <div class="create-instance-fields">
                <div class="create-field-section">
                  <h4>Identity</h4>
                  <div class="create-field-grid">
                    <div class="form-group">
                      <label for="new-bot-name">Display Name</label>
                      <input id="new-bot-name" v-model="newBotName" class="input" placeholder="Main Music Bot" />
                    </div>
                    <div class="form-group">
                      <label for="new-bot-nickname">TeamSpeak Nickname</label>
                      <input id="new-bot-nickname" v-model="newBotNickname" class="input" placeholder="MusicBot" />
                    </div>
                  </div>
                </div>
                <div class="create-field-section">
                  <h4>Server Connection</h4>
                  <div class="create-field-grid create-server-grid">
                    <div class="form-group">
                      <label for="new-bot-server">Server Address</label>
                      <input id="new-bot-server" v-model="newBotServer" class="input" placeholder="127.0.0.1 or ts.example.com" />
                    </div>
                    <div class="form-group">
                      <label for="new-bot-port">Voice Port</label>
                      <input id="new-bot-port" v-model.number="newBotPort" type="number" min="1" max="65535" class="input" placeholder="9987" />
                    </div>
                    <div class="form-group">
                      <label for="new-bot-protocol">Server Protocol</label>
                      <select id="new-bot-protocol" v-model="newBotProtocol" class="input">
                        <option value="">Auto-detect</option>
                        <option value="ts3">TS3</option>
                        <option value="ts6">TS6</option>
                      </select>
                    </div>
                    <div class="form-group">
                      <label for="new-bot-ts6key">TS6 API Key (optional)</label>
                      <input id="new-bot-ts6key" v-model="newBotTs6ApiKey" class="input" type="password" placeholder="Optional for TS6" />
                    </div>
                    <div class="form-group create-field-wide">
                      <label for="new-bot-password">Server Password (optional)</label>
                      <input id="new-bot-password" v-model="newBotServerPassword" class="input" type="password" placeholder="Leave blank if server has no password" />
                    </div>
                  </div>
                </div>
                <div class="create-field-section">
                  <h4>Default Channel &amp; Poke Allow-List</h4>
                  <div class="create-field-grid">
                    <div class="form-group">
                      <label for="new-bot-channel">Channel Name (optional)</label>
                      <input id="new-bot-channel" v-model="newBotChannel" :disabled="!!newBotChannelId" class="input" :class="{ disabled: !!newBotChannelId }" placeholder="Music" />
                    </div>
                    <div class="form-group">
                      <label for="new-bot-channel-id">Channel ID (optional)</label>
                      <input id="new-bot-channel-id" v-model="newBotChannelId" :disabled="!!newBotChannel" class="input" :class="{ disabled: !!newBotChannel }" placeholder="e.g. 12" />
                    </div>
                    <div class="form-group create-field-wide">
                      <label for="new-bot-channel-password">Channel Password (optional)</label>
                      <input id="new-bot-channel-password" v-model="newBotChannelPassword" class="input" type="password" placeholder="Leave blank if channel has no password" />
                    </div>
                    <div class="form-group">
                      <label for="new-bot-allowed-groups">Allowed Server Groups (Poke)</label>
                      <input id="new-bot-allowed-groups" v-model="newBotAllowedGroupsText" class="input" placeholder="e.g. 6, 12" />
                    </div>
                    <div class="form-group">
                      <label for="new-bot-allowed-users">Allowed Users (Client UIDs for Poke)</label>
                      <input id="new-bot-allowed-users" v-model="newBotAllowedUsersText" class="input" placeholder="Comma-separated TeamSpeak UIDs" />
                    </div>
                  </div>
                  <p class="create-field-hint">Fill either channel name or channel ID. Poke allow-lists are optional (fail-closed if left empty).</p>
                </div>
                <p v-if="createBotError" class="user-error">{{ createBotError }}</p>
                <div class="create-instance-actions">
                  <button class="btn-primary" @click="createBot">Create Bot</button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Bot Profile -->
        <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'bots'">
          <h2 class="section-title">Bot Profile (TeamSpeak Presence)</h2>
          <p class="profile-section-hint">Control how each bot displays track info in TeamSpeak. Items with a warning trigger client notification sounds in the channel.</p>
          <div v-if="store.bots.length === 0" class="empty-hint">No bot instances yet. Create one above first.</div>
          <div v-else class="profile-bot-list">
            <div v-for="bot in store.bots" :key="bot.id" class="profile-bot">
              <button
                class="profile-bot-header"
                :class="{ expanded: profileExpanded[bot.id] }"
                @click="toggleProfileExpanded(bot.id)"
              >
                <Icon :icon="profileExpanded[bot.id] ? 'mdi:chevron-down' : 'mdi:chevron-right'" />
                <span class="profile-bot-name">{{ bot.name }}</span>
              </button>
              <div v-if="profileExpanded[bot.id]" class="profile-toggles">
                <div v-if="profileLoadError[bot.id]" class="profile-loading profile-error">
                  {{ profileLoadError[bot.id] }}
                  <button class="btn-link" @click="loadProfileConfig(bot.id)">Retry</button>
                </div>
                <div v-else-if="!profileConfigs[bot.id]" class="profile-loading">Loading...</div>
                <label
                  v-else
                  v-for="t in PROFILE_TOGGLES"
                  :key="t.key"
                  class="profile-toggle"
                >
                  <div class="profile-toggle-text">
                    <div class="profile-toggle-label">
                      {{ t.label }}
                      <span v-if="t.warning" class="profile-warn-tag">{{ t.warning }}</span>
                    </div>
                    <div class="profile-toggle-hint">{{ t.hint }}</div>
                  </div>
                  <input
                    type="checkbox"
                    class="profile-toggle-switch"
                    :checked="profileConfigs[bot.id][t.key]"
                    @change="updateProfile(bot.id, t.key, ($event.target as HTMLInputElement).checked)"
                  />
                </label>
                <div v-if="profileConfigs[bot.id]" class="profile-toggle profile-toggle-static">
                  <div class="profile-toggle-text">
                    <div class="profile-toggle-label">Custom Avatar</div>
                    <div class="profile-toggle-hint">Restored whenever playback stops, regardless of cover sync.</div>
                  </div>
                  <CustomAvatarRow :bot-id="bot.id" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Network & Proxy Settings -->
        <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'network'">
          <h2 class="section-title">Proxy Settings</h2>
          <p class="profile-section-hint">
            Route all outbound media searches, yt-dlp extractions, direct stream probes, and FFmpeg audio downloads through a single HTTP or SOCKS5 proxy.
            When enabled, proxy errors fail loudly without silently falling back to a direct connection.
          </p>
          <div class="account-card">
            <label class="profile-toggle behavior-toggle svc-toggle">
              <div class="profile-toggle-text">
                <div class="profile-toggle-label">Enable Proxy for Media Fetches</div>
                <div class="profile-toggle-hint">Applies immediately to yt-dlp, FFmpeg, and HTTP stream probes without restarting.</div>
              </div>
              <input v-model="proxyForm.enabled" type="checkbox" class="profile-toggle-switch" />
            </label>

            <div class="setting-row svc-row">
              <div class="setting-label">Protocol</div>
              <div class="svc-btn-group">
                <button
                  type="button"
                  class="svc-choice"
                  :class="{ active: proxyForm.protocol === 'http' }"
                  @click="proxyForm.protocol = 'http'"
                >HTTP</button>
                <button
                  type="button"
                  class="svc-choice"
                  :class="{ active: proxyForm.protocol === 'socks5' }"
                  @click="proxyForm.protocol = 'socks5'"
                >SOCKS5</button>
              </div>
            </div>

            <div class="form-row">
              <div class="form-group" style="flex:2">
                <label for="proxy-host">Proxy Host</label>
                <input id="proxy-host" v-model="proxyForm.host" class="input" autocomplete="off" placeholder="127.0.0.1" />
              </div>
              <div class="form-group" style="flex:1">
                <label for="proxy-port">Port</label>
                <input id="proxy-port" v-model.number="proxyForm.port" type="number" min="1" max="65535" class="input" placeholder="7890" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group" style="flex:1">
                <label for="proxy-user">Username (optional)</label>
                <input id="proxy-user" v-model="proxyForm.username" class="input" autocomplete="off" placeholder="Optional" />
              </div>
              <div class="form-group" style="flex:1">
                <label for="proxy-pass">
                  Password (optional)
                  <span class="svc-secret-hint" :class="{ set: proxyHasPassword }">
                    {{ proxyHasPassword ? 'Set' : 'Not set' }}
                  </span>
                </label>
                <input
                  id="proxy-pass"
                  v-model="proxyForm.password"
                  class="input"
                  type="password"
                  autocomplete="new-password"
                  :disabled="proxyForm.clearPassword"
                  placeholder="Leave blank to keep saved password"
                />
                <label v-if="proxyHasPassword" class="proxy-clear-row">
                  <input v-model="proxyForm.clearPassword" type="checkbox" />
                  Clear saved password
                </label>
              </div>
            </div>

            <div class="svc-actions">
              <button type="button" class="btn-secondary" :disabled="proxyTesting || proxySaving" @click="testProxy">
                {{ proxyTesting ? 'Testing Proxy...' : 'Test Proxy' }}
              </button>
              <button type="button" class="btn-primary" :disabled="proxySaving || proxyTesting" @click="saveProxy">
                {{ proxySaving ? 'Saving...' : 'Save Proxy Settings' }}
              </button>
            </div>
            <p v-if="proxyMessage" class="svc-message" :class="`tone-${proxyMessage.tone}`" role="status">
              {{ proxyMessage.text }}
            </p>
          </div>
        </section>

        <!-- WebUI Bind Address -->
        <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'network'">
          <h2 class="section-title">Local WebUI Server Binding</h2>
          <p class="profile-section-hint">
            By default TSMusicBot binds strictly to loopback (<code>127.0.0.1:19300</code>). Environment variables <code>WEB_HOST</code> and <code>WEB_PORT</code> override saved values.
          </p>
          <div class="form-row">
            <div class="form-group" style="flex:2">
              <label for="web-host">Bind Host</label>
              <input id="web-host" v-model="webBindForm.webHost" class="input" placeholder="127.0.0.1" />
            </div>
            <div class="form-group" style="flex:1">
              <label for="web-port">Port</label>
              <input id="web-port" v-model.number="webBindForm.webPort" type="number" min="1" max="65535" class="input" placeholder="19300" />
            </div>
          </div>
          <div class="svc-actions">
            <button type="button" class="btn-primary" :disabled="webBindSaving" @click="saveWebBind">
              {{ webBindSaving ? 'Saving...' : 'Save Server Binding' }}
            </button>
          </div>
          <p v-if="webBindError" class="svc-message tone-warn" role="alert">{{ webBindError }}</p>
          <div v-if="restartRequiredBanner" class="restart-banner" role="status">
            <Icon icon="mdi:restart-alert" />
            <span>WebUI bind host/port updated in config. Restart TSMusicBot for the new address to take effect.</span>
          </div>
        </section>

        <!-- Music Sources: Free Public Sources -->
        <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'music'">
          <h2 class="section-title">Free Public Audio Sources</h2>
          <p class="profile-section-hint">
            Enable or disable built-in free sources. YouTube and SoundCloud use <code>yt-dlp</code>; Direct Stream plays public HTTP/HLS audio and radio URLs.
          </p>
          <div class="source-check-grid">
            <label v-for="src in FREE_SOURCES" :key="src.id" class="perm-check">
              <input
                type="checkbox"
                :checked="enabledProviders.includes(src.id)"
                :disabled="!enabledProvidersLoaded || freeSourcesSaving"
                @change="toggleFreeSource(src.id, ($event.target as HTMLInputElement).checked)"
              />
              {{ src.label }}
            </label>
          </div>
          <p v-if="freeSourcesMessage" class="svc-message tone-ok" role="status">{{ freeSourcesMessage }}</p>
        </section>

        <!-- Jellyfin (Optional) -->
        <section v-if="can('platform.auth') || can('bot.manage')" class="settings-section" v-show="activeCategory === 'music'">
          <h2 class="section-title">Jellyfin Library (Optional)</h2>
          <div class="account-card">
            <div class="account-header">
              <Icon icon="mdi:jellyfish" class="account-icon jellyfin-icon" />
              <div class="account-info">
                <div class="account-name">Jellyfin</div>
                <div class="account-status" :class="{ logged: jellyfinAuth.loggedIn }">
                  {{ jellyfinAuth.loggedIn ? `Connected: ${jellyfinAuth.nickname}` : 'Not connected' }}
                </div>
              </div>
            </div>

            <label class="profile-toggle behavior-toggle svc-toggle">
              <div class="profile-toggle-text">
                <div class="profile-toggle-label">Enable Jellyfin Source</div>
                <div class="profile-toggle-hint">Adds Jellyfin to WebUI search, home sections, and chat commands (<code>!play -j</code>). Click Save to apply.</div>
              </div>
              <input v-model="jellyfinEnabledForm" type="checkbox" class="profile-toggle-switch" />
            </label>

            <div class="form-group">
              <label>Server URL</label>
              <input v-model="jellyfinForm.serverUrl" class="input" autocomplete="off" placeholder="https://jellyfin.example.com" />
            </div>

            <div class="setting-row svc-row">
              <div class="setting-label">Authentication Mode</div>
              <div class="svc-btn-group">
                <button
                  type="button"
                  class="svc-choice"
                  :class="{ active: jellyfinForm.authMode === 'userpass' }"
                  @click="jellyfinForm.authMode = 'userpass'"
                >Username &amp; Password</button>
                <button
                  type="button"
                  class="svc-choice"
                  :class="{ active: jellyfinForm.authMode === 'apikey' }"
                  @click="jellyfinForm.authMode = 'apikey'"
                >API Key</button>
              </div>
            </div>

            <template v-if="jellyfinForm.authMode === 'userpass'">
              <div class="form-group">
                <label>Username</label>
                <input v-model="jellyfinForm.username" class="input" autocomplete="off" placeholder="Jellyfin username" />
              </div>
              <div class="form-group">
                <label>
                  Password
                  <span class="svc-secret-hint" :class="{ set: jellyfinHasPassword }">
                    {{ jellyfinHasPassword ? 'Set' : 'Not set' }}
                  </span>
                </label>
                <input
                  v-model="jellyfinForm.password"
                  class="input"
                  type="password"
                  autocomplete="off"
                  placeholder="Leave blank to keep saved password"
                />
              </div>
            </template>
            <template v-else>
              <div class="form-group">
                <label>
                  API Key
                  <span class="svc-secret-hint" :class="{ set: jellyfinHasApiKey }">
                    {{ jellyfinHasApiKey ? 'Set' : 'Not set' }}
                  </span>
                </label>
                <input
                  v-model="jellyfinForm.apiKey"
                  class="input"
                  type="password"
                  autocomplete="off"
                  placeholder="Leave blank to keep saved API key"
                />
              </div>
              <div class="form-group">
                <label>User ID</label>
                <input v-model="jellyfinForm.userId" class="input" autocomplete="off" placeholder="Jellyfin user ID for this key" />
              </div>
            </template>

            <div class="svc-actions">
              <button class="btn-secondary" :disabled="jellyfinTesting" @click="testJellyfin">
                {{ jellyfinTesting ? 'Testing...' : 'Test Connection' }}
              </button>
              <button class="btn-primary" :disabled="jellyfinSaving" @click="saveJellyfin">
                {{ jellyfinSaving ? 'Saving...' : 'Save' }}
              </button>
            </div>
            <p v-if="jellyfinMessage" class="svc-message" :class="`tone-${jellyfinMessageTone}`">{{ jellyfinMessage }}</p>
          </div>
        </section>

        <!-- Subsonic (Optional) -->
        <section v-if="can('platform.auth') || can('bot.manage')" class="settings-section" v-show="activeCategory === 'music'">
          <h2 class="section-title">Subsonic / Navidrome Library (Optional)</h2>
          <div class="account-card">
            <p v-if="!can('bot.manage')" class="profile-section-hint">
              Managing Subsonic settings requires the "Bot Management" permission.
            </p>
            <p v-else-if="!subsonicLoaded" class="profile-section-hint">
              {{ subsonicLoadFailed ? 'Failed to load Subsonic settings. Refresh the page to retry.' : 'Loading Subsonic settings...' }}
            </p>
            <fieldset class="subsonic-fields" :disabled="!can('bot.manage') || !subsonicLoaded || subsonicBusy !== null">
              <label class="profile-toggle behavior-toggle svc-toggle">
                <div class="profile-toggle-text">
                  <div class="profile-toggle-label">Enable Subsonic Source</div>
                  <div class="profile-toggle-hint">Adds Subsonic to WebUI search, home sections, and chat commands (<code>!play -u</code>). Click Save to apply.</div>
                </div>
                <input v-model="subsonicForm.enabled" type="checkbox" class="profile-toggle-switch" />
              </label>
              <div class="form-group">
                <label for="subsonic-server">Server URL</label>
                <input id="subsonic-server" v-model="subsonicForm.serverUrl" class="input" type="url" autocomplete="off" placeholder="https://music.example.com" />
              </div>
              <div class="form-group">
                <label for="subsonic-username">Username</label>
                <input id="subsonic-username" v-model="subsonicForm.username" class="input" autocomplete="off" />
              </div>
              <div class="form-group">
                <label for="subsonic-password">Password</label>
                <input
                  id="subsonic-password"
                  v-model="subsonicForm.password"
                  class="input"
                  type="password"
                  autocomplete="new-password"
                  :placeholder="subsonicHasPassword ? 'Leave blank if server URL and username are unchanged' : 'Subsonic password'"
                />
              </div>
              <div class="svc-actions">
                <button class="btn-secondary" type="button" @click="submitSubsonic('test')">
                  {{ subsonicBusy === 'test' ? 'Testing...' : 'Test Connection' }}
                </button>
                <button class="btn-primary" type="button" @click="submitSubsonic('save')">
                  {{ subsonicBusy === 'save' ? 'Saving...' : 'Save' }}
                </button>
              </div>
            </fieldset>
            <p v-if="subsonicMessage" class="svc-message" :class="`tone-${subsonicMessage.tone}`" role="status">{{ subsonicMessage.text }}</p>
          </div>
        </section>

        <!-- Default Audio Source -->
        <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'playback'">
          <h2 class="section-title">Default Audio Source</h2>
          <p class="profile-section-hint">
            Choose which source is searched when no platform flag is given in chat (<code>!play &lt;query&gt;</code>) or WebUI search.
            "Auto" follows built-in priority (YouTube &rarr; SoundCloud &rarr; Direct Stream &rarr; Jellyfin &rarr; Subsonic).
          </p>
          <div class="setting-row">
            <div class="setting-label">
              <Icon icon="mdi:music-box-multiple-outline" class="setting-icon" />
              Default Source
            </div>
            <div class="prefix-input-wrap">
              <select v-model="defaultPlatformForm" class="input input-sm default-source-select">
                <option value="">Auto (priority order)</option>
                <option v-for="opt in defaultSourceOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
              <button class="btn-primary" :disabled="defaultSourceSaving" @click="saveDefaultSource">
                {{ defaultSourceSaving ? 'Saving...' : 'Save' }}
              </button>
            </div>
          </div>
          <p v-if="defaultSourceMessage" class="svc-message" :class="`tone-${defaultSourceMessageTone}`">{{ defaultSourceMessage }}</p>
        </section>

        <!-- Audio Quality (Self-hosted Jellyfin / Subsonic) -->
        <section v-if="can('quality') && (enabledProviders.includes('jellyfin') || enabledProviders.includes('subsonic'))" class="settings-section" v-show="activeCategory === 'playback'">
          <h2 class="section-title">Self-Hosted Stream Quality</h2>
          <div v-if="enabledProviders.includes('jellyfin')" class="setting-row">
            <div class="setting-label">
              <Icon icon="mdi:jellyfish" class="setting-icon" />
              Jellyfin Quality
            </div>
            <div class="quality-options">
              <button
                v-for="q in jellyfinQualityLevels"
                :key="q.value"
                class="quality-btn"
                :class="{ active: jellyfinQuality === q.value }"
                @click="setJellyfinQuality(q.value)"
              >
                <div class="quality-name">{{ q.label }}</div>
                <div class="quality-desc">{{ q.desc }}</div>
              </button>
            </div>
          </div>
          <div v-if="enabledProviders.includes('subsonic')" class="setting-row">
            <div class="setting-label">Subsonic Quality</div>
            <div class="quality-options">
              <button
                v-for="q in subsonicQualityLevels"
                :key="q.value"
                class="quality-btn"
                :class="{ active: subsonicQuality === q.value }"
                :disabled="qualitySaving"
                @click="setQuality(q.value, 'subsonic')"
              >
                <div class="quality-name">{{ q.label }}</div>
                <div class="quality-desc">{{ q.desc }}</div>
              </button>
            </div>
          </div>
        </section>

        <!-- Playback Behavior -->
        <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'playback'">
          <h2 class="section-title">Playback Behavior</h2>
          <div class="setting-row">
            <div class="setting-label">
              <Icon icon="mdi:timer-off-outline" class="setting-icon" />
              <div>
                <div>Idle Disconnect Timeout</div>
                <div style="font-size:12px; opacity:0.6; margin-top:2px">Disconnect automatically when no listeners are present (0 = stay connected)</div>
              </div>
            </div>
            <div class="prefix-input-wrap">
              <input
                v-model.number="idleTimeout"
                type="number"
                min="0"
                class="input input-sm"
                style="max-width:80px"
                placeholder="0"
              />
              <span style="font-size:13px; opacity:0.7">minutes</span>
              <button class="btn-primary" @click="saveIdleTimeout">Save</button>
            </div>
          </div>

          <label class="profile-toggle behavior-toggle">
            <div class="profile-toggle-text">
              <div class="profile-toggle-label">Auto-pause when channel is empty</div>
              <div class="profile-toggle-hint">Pause playback when no listeners remain and automatically resume when someone joins.</div>
            </div>
            <input
              v-model="autoPauseOnEmpty"
              type="checkbox"
              class="profile-toggle-switch"
              @change="saveAutoPause"
            />
          </label>

          <label class="profile-toggle behavior-toggle">
            <div class="profile-toggle-text">
              <div class="profile-toggle-label">Voice Ducking</div>
              <div class="profile-toggle-hint">Automatically lower music volume while another client is speaking and restore it afterward.</div>
            </div>
            <input
              v-model="voiceDuckingEnabled"
              type="checkbox"
              class="profile-toggle-switch"
              :disabled="voiceDuckingControlsDisabled"
              @change="saveVoiceDucking"
            />
          </label>

          <div class="setting-row voice-ducking-volume">
            <div class="setting-label">
              <Icon icon="mdi:volume-minus" class="setting-icon" />
              <div>
                <div>Ducked Volume Level</div>
                <div class="voice-ducking-hint">Percentage of normal volume kept while someone is speaking (e.g. 30%).</div>
              </div>
            </div>
            <div class="voice-ducking-controls">
              <input
                v-model.number="voiceDuckingVolumePercent"
                type="range"
                min="0"
                max="100"
                step="0.1"
                class="voice-ducking-range"
                :disabled="voiceDuckingControlsDisabled"
                aria-label="Ducked volume percentage"
              />
              <div class="prefix-input-wrap">
                <input
                  v-model.number="voiceDuckingVolumePercent"
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  class="input input-sm"
                  style="max-width:80px"
                  :disabled="voiceDuckingControlsDisabled"
                  aria-label="Ducked volume percentage"
                  @blur="normalizeVoiceDuckingVolume"
                />
                <span class="voice-ducking-unit">%</span>
                <button class="btn-primary" :disabled="voiceDuckingControlsDisabled" @click="saveVoiceDucking">
                  {{ !voiceDuckingLoaded ? 'Loading...' : voiceDuckingSaving ? 'Saving...' : 'Save Level' }}
                </button>
              </div>
            </div>
            <p
              v-if="voiceDuckingMessage"
              class="voice-ducking-message"
              :class="`tone-${voiceDuckingMessageTone}`"
              :role="voiceDuckingMessageTone === 'warn' ? 'alert' : 'status'"
              :aria-live="voiceDuckingMessageTone === 'warn' ? 'assertive' : 'polite'"
              aria-atomic="true"
            >
              {{ voiceDuckingMessage }}
            </p>
          </div>

          <label class="profile-toggle behavior-toggle">
            <div class="profile-toggle-text">
              <div class="profile-toggle-label">Local Audio Playback</div>
              <div class="profile-toggle-hint">Allow uploading and playing local audio files. Guests still require the Upload Local Audio permission.</div>
            </div>
            <input
              v-model="localAudioEnabled"
              type="checkbox"
              class="profile-toggle-switch"
              :disabled="savedLocalAudio === null || localAudioSaving"
              @change="saveLocalAudioEnabled"
            />
          </label>
          <p v-if="localAudioError" class="svc-message tone-warn" role="alert">{{ localAudioError }}</p>

          <label class="profile-toggle behavior-toggle">
            <div class="profile-toggle-text">
              <div class="profile-toggle-label">Saved Queues &amp; Auto-Restore on Restart</div>
              <div class="profile-toggle-hint">Enable saving/loading queues via WebUI and chat (<code>!save</code> / <code>!load</code> / <code>!queues</code>) and restoring the live queue after restart.</div>
            </div>
            <input
              v-model="savedQueuesEnabled"
              type="checkbox"
              class="profile-toggle-switch"
              @change="saveSavedQueuesEnabled"
            />
          </label>

          <label class="profile-toggle behavior-toggle">
            <div class="profile-toggle-text">
              <div class="profile-toggle-label">Keep Queue When Playing a Single Track</div>
              <div class="profile-toggle-hint">Insert single-track play requests after the current track and play immediately instead of clearing the queue.</div>
            </div>
            <input
              v-model="playKeepsQueue"
              type="checkbox"
              class="profile-toggle-switch"
              @change="savePlayKeepsQueue"
            />
          </label>
        </section>

        <!-- Command Settings -->
        <section v-if="!session.isGuest.value" class="settings-section" v-show="activeCategory === 'commands'">
          <h2 class="section-title">Chat &amp; Poke Commands</h2>
          <p class="profile-section-hint">
            Channel chat and private messages use the command prefix (default <code>!</code>). TeamSpeak pokes accept commands with or without the prefix (e.g. <code>play song</code> or <code>!skip</code>).
          </p>
          <div class="setting-row">
            <div class="setting-label">
              <Icon icon="mdi:console" class="setting-icon" />
              Command Prefix
            </div>
            <div class="prefix-input-wrap">
              <input v-model="commandPrefix" class="input input-sm" placeholder="!" readonly />
            </div>
          </div>
        </section>

        <!-- Command Permissions (Admin only) -->
        <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'commands'">
          <h2 class="section-title">Global Admin Server Groups</h2>
          <p class="profile-section-hint">
            Restrict administrative TeamSpeak chat commands (<code>stop</code> / <code>clear</code> / <code>remove</code> / <code>move</code> / <code>vol</code> / <code>mode</code>) to specific Server Group IDs (comma-separated).
            Leave blank for unrestricted channel mode. These groups are also merged with each bot's per-bot poke allow-list.
          </p>
          <div class="setting-row">
            <div class="prefix-input-wrap">
              <input v-model="adminGroupsText" class="input input-sm" style="max-width:220px" placeholder="e.g. 6, 8" />
              <button class="btn-primary" :disabled="adminGroupsSaving" @click="saveAdminGroups">
                {{ adminGroupsSaving ? 'Saving...' : 'Save' }}
              </button>
            </div>
          </div>
        </section>

        <!-- Guest Mode (Admin only) -->
        <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'access'">
          <h2 class="section-title">Guest Mode</h2>
          <p class="profile-section-hint">Allow visitors to enter and request tracks without signing in (disabled by default). Guests cannot view or modify server settings.</p>

          <label class="profile-toggle behavior-toggle">
            <div class="profile-toggle-text">
              <div class="profile-toggle-label">Allow Guest Access</div>
              <div class="profile-toggle-hint">Shows a "Continue as Guest" button on the login screen. Turning this off invalidates active guest sessions immediately.</div>
            </div>
            <input v-model="guestMode.enabled" type="checkbox" class="profile-toggle-switch" :disabled="guestControlsDisabled" />
          </label>

          <div v-if="guestMode.enabled" class="perm-group">
            <div class="perm-group-title">Guest Permissions</div>
            <p class="profile-section-hint">"Upload Local Audio" also allows video files (audio track extracted). Queueing and playback are granted separately.</p>
            <div class="perm-checks">
              <label v-for="f in GUEST_FLAGS" :key="f.token" class="perm-check">
                <input type="checkbox" v-model="guestMode.permissions[f.token]" :disabled="guestControlsDisabled" />
                {{ f.label }}
              </label>
            </div>
          </div>

          <div v-if="guestMode.enabled" class="perm-group">
            <div class="perm-group-title">Accessible Bots</div>
            <label class="perm-check">
              <input type="checkbox" v-model="guestMode.botsAll" :disabled="guestControlsDisabled" />
              All Bots
            </label>
            <div v-if="!guestMode.botsAll" class="perm-checks perm-bots">
              <label v-for="bot in store.bots" :key="bot.id" class="perm-check">
                <input
                  type="checkbox"
                  :checked="guestMode.selectedBotIds.includes(bot.id)"
                  :disabled="guestControlsDisabled"
                  @change="toggleGuestBot(bot.id, ($event.target as HTMLInputElement).checked)"
                />
                {{ bot.name }}
              </label>
              <span v-if="store.bots.length === 0" class="user-empty">No bots configured yet.</span>
            </div>
          </div>

          <div class="form-actions">
            <button class="btn-primary" :disabled="guestControlsDisabled" @click="saveGuestMode">
              {{ guestSaving ? 'Saving...' : 'Save Guest Settings' }}
            </button>
          </div>
          <p
            v-if="guestMessage"
            class="svc-message"
            :class="`tone-${guestMessage.tone}`"
            :role="guestMessage.tone === 'warn' ? 'alert' : 'status'"
          >{{ guestMessage.text }}</p>
          <p v-else-if="!guestLoaded" class="svc-message" role="status">Loading guest settings...</p>
        </section>

        <!-- User Management (Admin only) -->
        <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'access'">
          <h2 class="section-title">User Management</h2>
          <div class="user-list">
            <div v-for="u in userList" :key="u.id" class="user-row-wrap">
              <div class="user-item">
                <div class="user-info">
                  <div class="user-name">
                    {{ u.username }}
                    <span class="user-role-badge" :class="`role-${u.role}`">
                      {{ u.role === 'admin' ? 'Admin' : 'Member' }}
                    </span>
                    <span v-if="session.currentUser.value && u.id === session.currentUser.value.id" class="user-self-badge">You</span>
                  </div>
                  <div class="user-created">Created {{ formatDate(u.createdAt) }}</div>
                </div>
                <div class="user-actions">
                  <span v-if="u.role === 'admin'" class="perm-admin-label">All permissions (Admin)</span>
                  <button
                    v-else
                    class="btn-sm"
                    :class="{ 'btn-primary': permEditingId === u.id }"
                    @click="onTogglePermEditor(u)"
                  >
                    <Icon icon="mdi:shield-key" /> Permissions
                  </button>
                  <button
                    v-if="u.role === 'member'"
                    class="btn-sm"
                    :class="{ 'btn-primary': djEditingId === u.id }"
                    :aria-expanded="djEditingId === u.id"
                    @click="djEditingId = djEditingId === u.id ? null : u.id"
                  >
                    <Icon icon="mdi:timer-outline" /> Temp DJ
                  </button>
                  <button class="btn-sm" @click="openResetPassword(u)">
                    <Icon icon="mdi:lock-reset" /> Reset Password
                  </button>
                  <button
                    class="btn-sm"
                    :disabled="changingRoleId === u.id || isLastAdmin(u)"
                    :title="isLastAdmin(u) ? 'Cannot demote the last admin' : (u.role === 'admin' ? 'Demote to Member' : 'Promote to Admin')"
                    @click="onToggleRole(u)"
                  >
                    <Icon icon="mdi:account-cog" />
                    {{ u.role === 'admin' ? 'Make Member' : 'Make Admin' }}
                  </button>
                  <button
                    class="btn-sm btn-delete"
                    :disabled="!!(session.currentUser.value && u.id === session.currentUser.value.id) || isLastAdmin(u)"
                    :title="session.currentUser.value && u.id === session.currentUser.value.id ? 'Cannot delete your own account' : (isLastAdmin(u) ? 'Cannot delete the last admin' : 'Delete user')"
                    @click="onDeleteUser(u)"
                  >
                    <Icon icon="mdi:delete" />
                  </button>
                </div>
              </div>

              <TemporaryDjEditor
                v-if="u.role === 'member' && djEditingId === u.id"
                :key="u.id"
                :member-id="u.id"
                :bots="store.bots"
              />

              <div v-if="permEditingId === u.id" class="perm-editor">
                <div v-if="permLoading" class="user-empty">Loading permissions...</div>
                <template v-else>
                  <div class="perm-group">
                    <div class="perm-group-title">Capabilities</div>
                    <div class="perm-checks">
                      <label v-for="cap in CAPABILITIES" :key="cap.token" class="perm-check">
                        <input
                          type="checkbox"
                          :checked="permDraft.capabilities.includes(cap.token)"
                          @change="toggleCapability(cap.token, ($event.target as HTMLInputElement).checked)"
                        />
                        {{ cap.label }}
                      </label>
                    </div>
                  </div>

                  <div class="perm-group">
                    <div class="perm-group-title">Bot Access</div>
                    <label class="perm-check">
                      <input type="checkbox" v-model="permDraft.botsAll" />
                      All Bots
                    </label>
                    <div v-if="!permDraft.botsAll" class="perm-checks perm-bots">
                      <label v-for="bot in store.bots" :key="bot.id" class="perm-check">
                        <input
                          type="checkbox"
                          :checked="permDraft.selectedBotIds.includes(bot.id)"
                          @change="toggleBotSelection(bot.id, ($event.target as HTMLInputElement).checked)"
                        />
                        {{ bot.name }}
                      </label>
                      <span v-if="store.bots.length === 0" class="user-empty">No bots configured yet.</span>
                    </div>
                  </div>

                  <p v-if="permError" class="user-error">{{ permError }}</p>
                  <div class="form-actions">
                    <button class="btn-sm" @click="permEditingId = null">Cancel</button>
                    <button class="btn-sm btn-primary" :disabled="permSaving" @click="onSavePermissions(u)">
                      {{ permSaving ? 'Saving...' : 'Save' }}
                    </button>
                  </div>
                </template>
              </div>
            </div>
            <div v-if="userList.length === 0 && !userLoadError" class="user-empty">Loading...</div>
            <div v-if="userLoadError" class="user-error">{{ userLoadError }}</div>
          </div>

          <form class="user-add-form" @submit.prevent="onCreateUser">
            <input v-model="newUser.username" class="input" placeholder="Username (3-32 chars)" required />
            <input v-model="newUser.password" type="password" class="input" placeholder="Password (min. 8 chars)" minlength="8" required />
            <select v-model="newUser.role" class="input user-role-select">
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
            <button class="btn-sm btn-primary" type="submit" :disabled="creatingUser">
              {{ creatingUser ? 'Creating...' : 'Add User' }}
            </button>
          </form>
          <p v-if="userMutationError" class="user-error">{{ userMutationError }}</p>

          <!-- Reset password modal -->
          <div v-if="resetTarget" class="edit-modal-overlay" @click.self="resetTarget = null">
            <div class="edit-modal">
              <h3 class="modal-title">Reset Password for {{ resetTarget.username }}</h3>
              <p class="modal-hint">All active sessions for this user will be signed out.</p>
              <div class="form-group">
                <label>New Password (min. 8 characters)</label>
                <input v-model="resetPassword" type="password" class="input" minlength="8" />
              </div>
              <p v-if="resetError" class="user-error">{{ resetError }}</p>
              <div class="form-actions">
                <button class="btn-sm" @click="resetTarget = null">Cancel</button>
                <button class="btn-sm btn-primary" :disabled="resettingPw" @click="onConfirmReset">
                  {{ resettingPw ? 'Saving...' : 'Confirm Reset' }}
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- API Keys -->
        <section v-if="!session.isGuest.value" class="settings-section" v-show="activeCategory === 'account'">
          <h2 class="section-title">API Keys</h2>
          <p class="apikey-hint">
            Call the local REST API using <code>Authorization: Bearer</code> or <code>X-API-Key</code>.
            Keys inherit your account permissions; plaintext is displayed only once at creation.
          </p>
          <div class="user-list">
            <div v-for="k in apiKeyList" :key="k.id" class="user-item">
              <div class="user-info">
                <div class="user-name">{{ k.name }}</div>
                <div class="apikey-meta">
                  <code class="apikey-prefix">{{ k.keyPrefix }}...</code>
                  <span>Created {{ formatDate(k.createdAt) }}</span>
                  <span>{{ k.lastUsedAt ? `Last used ${formatDate(k.lastUsedAt)}` : 'Never used' }}</span>
                </div>
              </div>
              <div class="user-actions">
                <button class="btn-sm btn-delete" title="Revoke key" @click="onRevokeApiKey(k)">
                  <Icon icon="mdi:delete" />
                </button>
              </div>
            </div>
            <div v-if="apiKeyList.length === 0 && !apiKeyLoadError" class="user-empty">No API keys yet.</div>
            <div v-if="apiKeyLoadError" class="user-error">{{ apiKeyLoadError }}</div>
          </div>

          <form class="user-add-form" @submit.prevent="onCreateApiKey">
            <input v-model="newApiKeyName" class="input" placeholder="Key name (e.g. automation)" maxlength="64" required />
            <button class="btn-sm btn-primary" type="submit" :disabled="creatingApiKey">
              {{ creatingApiKey ? 'Creating...' : 'Create Key' }}
            </button>
          </form>
          <p v-if="apiKeyMutationError" class="user-error">{{ apiKeyMutationError }}</p>

          <div v-if="createdKey" class="edit-modal-overlay" @click.self="createdKey = null">
            <div class="edit-modal">
              <h3 class="modal-title">API Key "{{ createdKey.key.name }}" Created</h3>
              <p class="modal-hint">Copy this key now. It will not be shown again after you close this dialog.</p>
              <div class="apikey-raw-row">
                <code class="apikey-raw">{{ createdKey.rawKey }}</code>
                <button class="btn-sm" @click="copyCreatedKey">
                  <Icon icon="mdi:content-copy" /> Copy
                </button>
              </div>
              <p v-if="keyCopied" class="apikey-copied">Copied to clipboard</p>
              <div class="form-actions">
                <button class="btn-sm btn-primary" @click="createdKey = null">Done</button>
              </div>
            </div>
          </div>
        </section>

        <!-- Audit Log -->
        <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'audit'">
          <h2 class="section-title">
            Audit Log
            <button class="audit-refresh-btn" @click="loadAudit" :disabled="auditLoading" title="Refresh">
              <Icon icon="mdi:refresh" :class="{ spinning: auditLoading }" />
            </button>
          </h2>
          <div v-if="auditLoadError" class="user-error">{{ auditLoadError }}</div>
          <div v-else-if="auditEntries.length === 0 && !auditLoading" class="user-empty">No audit events recorded</div>
          <div v-else class="audit-list">
            <div v-for="e in auditEntries" :key="e.id" class="audit-row">
              <div class="audit-time">{{ formatDateTime(e.timestamp) }}</div>
              <div class="audit-actor">{{ e.actorUsername ?? '—' }}</div>
              <div class="audit-action" :class="auditActionClass(e.action)">{{ describeAction(e) }}</div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick, onMounted } from 'vue';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import RoomControls from '../components/RoomControls.vue';
import AvatarUpload from '../components/AvatarUpload.vue';
import CustomAvatarRow from '../components/CustomAvatarRow.vue';
import AccentColorPicker from '../components/AccentColorPicker.vue';
import TemporaryDjEditor from '../components/TemporaryDjEditor.vue';
import { usePlayerStore } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { ACCENT_PRESETS, DEFAULT_ACCENT, accentTokens, readGuestAccent } from '../styles/accent.js';

const store = usePlayerStore();
const session = useSession();
const { can } = session;

function chooseAccent(color: string) {
  store.setAccentColor(color);
  accentSaveError.value = '';
}

function botStatusClass(bot: any) {
  if (!bot.connected) return 'offline';
  if (bot.playing) return 'playing';
  if (bot.paused) return 'paused';
  return 'online';
}

function botStatusText(bot: any) {
  if (!bot.connected) return 'Offline';
  if (bot.playing) return 'Playing';
  if (bot.paused) return 'Paused';
  return 'Online';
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

const commandPrefix = ref('!');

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
      text: err?.response?.data?.error || 'Proxy test request failed.',
    };
  } finally {
    proxyTesting.value = false;
  }
}

// WebUI bind settings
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
    if (res.data?.restartRequired) {
      restartRequiredBanner.value = true;
    } else {
      store.notify('Server binding unchanged', 'info');
    }
  } catch (err: any) {
    webBindError.value = err?.response?.data?.error || 'Failed to save server binding.';
  } finally {
    webBindSaving.value = false;
  }
}

// Free public sources toggles
const FREE_SOURCES = [
  { id: 'youtube', label: 'YouTube (yt-dlp)' },
  { id: 'soundcloud', label: 'SoundCloud (yt-dlp)' },
  { id: 'stream', label: 'Direct HTTP / HLS Streams & Radio' },
] as const;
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

// Audio quality (Jellyfin / Subsonic)
const subsonicQuality = ref('direct');
const qualitySaving = ref(false);
const subsonicQualityLevels = [
  { value: 'direct', label: 'Default', desc: 'Server default' },
  { value: 'standard', label: 'Standard', desc: '128kbps' },
  { value: 'higher', label: 'High', desc: '192kbps' },
  { value: 'exhigh', label: 'Very High', desc: '320kbps' },
  { value: 'lossless', label: 'Lossless', desc: 'FLAC' },
  { value: 'hires', label: 'Original', desc: 'No transcode' },
];
const jellyfinQuality = ref('direct');
const jellyfinQualityLevels = [
  { value: 'direct', label: 'Direct', desc: 'Original stream' },
  { value: '320', label: '320kbps', desc: 'Transcoded' },
  { value: '192', label: '192kbps', desc: 'Transcoded' },
  { value: '128', label: '128kbps', desc: 'Transcoded' },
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

// Self-hosted auth status & provider config
const jellyfinAuth = reactive({ loggedIn: false, nickname: '' });
const enabledProviders = ref<string[]>([]);
const enabledProvidersLoaded = ref(false);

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
    const res = await axios.post('/api/bot/settings', {
      defaultPlatform: defaultPlatformForm.value || null,
    });
    defaultPlatformForm.value = res.data?.defaultPlatform ?? '';
    await store.fetchProviders();
    defaultSourceMessageTone.value = 'ok';
    defaultSourceMessage.value = 'Saved';
  } catch (err: any) {
    defaultSourceMessageTone.value = 'warn';
    defaultSourceMessage.value = err?.response?.status === 403
      ? 'Permission denied (requires bot.manage)'
      : 'Failed to save default source';
  } finally {
    defaultSourceSaving.value = false;
  }
}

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
  Object.assign(subsonicForm, {
    enabled, serverUrl: config.serverUrl, username: config.username, password: '',
  });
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
    subsonicMessage.value = { tone: 'ok', text: 'Saved' };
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
    }
    if (res.data && 'defaultPlatform' in res.data) {
      defaultPlatformForm.value = res.data.defaultPlatform ?? '';
    }
    if (Array.isArray(res.data?.enabledProviders)) void refreshLibrarySources();
    jellyfinMessageTone.value = 'ok';
    jellyfinMessage.value = 'Saved';
    await checkAuthStatus();
  } catch (err: any) {
    jellyfinMessageTone.value = 'warn';
    jellyfinMessage.value = err?.response?.status === 403
      ? 'Permission denied (requires bot.manage)'
      : 'Failed to save Jellyfin settings';
  } finally {
    jellyfinSaving.value = false;
  }
}

async function testJellyfin() {
  jellyfinTesting.value = true;
  jellyfinMessage.value = '';
  try {
    const res = await axios.post('/api/auth/jellyfin/test', { ...jellyfinForm });
    if (res.data?.ok) {
      jellyfinMessageTone.value = 'ok';
      jellyfinMessage.value = `Connected: ${res.data.serverName ?? 'Jellyfin'} ${res.data.version ?? ''}`;
    } else {
      jellyfinMessageTone.value = 'warn';
      jellyfinMessage.value = `Connection failed: ${res.data?.error ?? 'Unknown error'}`;
    }
  } catch (err: any) {
    jellyfinMessageTone.value = 'warn';
    jellyfinMessage.value = err?.response?.status === 403
      ? 'Permission denied (requires platform.auth)'
      : 'Test request failed. Please try again.';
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
      try {
        await axios.put(`/api/bot/${res.data.id}/avatar`, { dataUrl: newBotAvatar.value });
      } catch (err) {
        console.warn('failed to set avatar on new bot', err);
      }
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

async function openEditBot(bot: any) {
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
    editForm.serverProtocol = '';
    editHasTs6ApiKey.value = false;
    editHasChannelPassword.value = false;
    editHasServerPassword.value = false;
    editForm.nickname = bot.name;
    editForm.defaultChannel = '';
    editForm.channelId = '';
    editForm.autoStart = false;
    editForm.allowedGroupsText = '';
    editForm.allowedUsersText = '';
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
      ...(editForm.clearTs6ApiKey
        ? { clearTs6ApiKey: true }
        : editForm.ts6ApiKey
          ? { ts6ApiKey: editForm.ts6ApiKey }
          : {}),
      nickname: editForm.nickname.trim(),
      defaultChannel: editForm.defaultChannel.trim(),
      channelId: editForm.channelId.trim(),
      ...(editForm.clearChannelPassword
        ? { clearChannelPassword: true }
        : editForm.channelPassword
          ? { channelPassword: editForm.channelPassword }
          : {}),
      ...(editForm.clearServerPassword
        ? { clearServerPassword: true }
        : editForm.serverPassword
          ? { serverPassword: editForm.serverPassword }
          : {}),
      autoStart: editForm.autoStart,
      allowedGroups: parseGroupList(editForm.allowedGroupsText),
      allowedUsers: parseUidList(editForm.allowedUsersText),
    });
    editingBot.value = null;
    await store.fetchBots();
    if (res.data?.moveError) {
      store.notify(`Bot settings saved, but could not move to channel: ${res.data.moveError}`, 'error');
    } else if (res.data?.moved) {
      store.notify('Bot settings saved and moved to channel', 'info');
    } else {
      store.notify('Bot settings saved', 'info');
    }
  } catch (err: any) {
    editBotError.value = err?.response?.data?.error || 'Failed to update bot settings.';
  }
}

async function toggleBot(botId: string, connected: boolean) {
  try {
    if (connected) {
      await axios.post(`/api/bot/${botId}/stop`);
    } else {
      await axios.post(`/api/bot/${botId}/start`);
    }
    await store.fetchBots();
  } catch (err: any) {
    store.notify(err?.response?.data?.error || 'Failed to change bot connection state', 'error');
  }
}

// Behavior settings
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
  voiceDuckingVolumePercent.value = typeof percent === 'number' && Number.isFinite(percent)
    ? Math.min(100, Math.max(0, percent))
    : 30;
  savedVoiceDucking = {
    enabled: voiceDuckingEnabled.value,
    volumePercent: voiceDuckingVolumePercent.value,
  };
}

async function loadGlobalSettings() {
  const voiceDuckingLoadRevision = voiceDuckingRequestRevision;
  try {
    const res = await axios.get('/api/bot/settings');
    webBindForm.webHost = res.data.webHost ?? '127.0.0.1';
    webBindForm.webPort = res.data.webPort ?? 19300;
    applyProxyFromServer(res.data.proxy);
    idleTimeout.value = res.data.idleTimeoutMinutes ?? 0;
    autoPauseOnEmpty.value = res.data.autoPauseOnEmpty ?? false;
    if (voiceDuckingLoadRevision === voiceDuckingRequestRevision) {
      applyVoiceDuckingConfig(res.data.voiceDucking ?? { enabled: false, volumePercent: 30 });
      voiceDuckingLoaded.value = true;
      voiceDuckingMessage.value = '';
    }
    if (savedLocalAudio.value === null && typeof res.data.localAudioEnabled === 'boolean') {
      savedLocalAudio.value = localAudioEnabled.value = res.data.localAudioEnabled;
      localAudioError.value = '';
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
    if (!voiceDuckingLoaded.value) {
      voiceDuckingMessageTone.value = 'warn';
      voiceDuckingMessage.value = 'Failed to load voice ducking settings. Refresh to retry.';
    }
  } finally {
    if (!guestLoaded.value) guestMessage.value = { tone: 'warn', text: 'Failed to load guest settings. Refresh to retry.' };
    if (savedLocalAudio.value === null) localAudioError.value = 'Failed to load local audio settings. Refresh to retry.';
  }
}

async function saveIdleTimeout() {
  try {
    await axios.post('/api/bot/settings', { idleTimeoutMinutes: idleTimeout.value });
    store.notify('Idle timeout saved', 'info');
  } catch {
    store.notify('Failed to save idle timeout', 'error');
  }
}

async function saveAutoPause() {
  try {
    await axios.post('/api/bot/settings', { autoPauseOnEmpty: autoPauseOnEmpty.value });
  } catch { /* ignore */ }
}

async function saveVoiceDucking() {
  if (!voiceDuckingLoaded.value || voiceDuckingSaving.value) return;
  voiceDuckingSaving.value = true;
  voiceDuckingRequestRevision++;
  voiceDuckingMessage.value = '';
  const submitted = {
    enabled: voiceDuckingEnabled.value,
    volumePercent: normalizeVoiceDuckingVolume(),
  };
  try {
    const res = await axios.post('/api/bot/settings', { voiceDucking: submitted });
    applyVoiceDuckingConfig(res.data?.voiceDucking ?? submitted);
    voiceDuckingMessageTone.value = 'ok';
    voiceDuckingMessage.value = 'Saved';
  } catch {
    applyVoiceDuckingConfig(savedVoiceDucking);
    voiceDuckingMessageTone.value = 'warn';
    voiceDuckingMessage.value = 'Failed to save voice ducking settings';
  } finally {
    voiceDuckingSaving.value = false;
  }
}

async function saveLocalAudioEnabled() {
  const previous = savedLocalAudio.value;
  if (previous === null || localAudioSaving.value) return;
  localAudioSaving.value = true;
  localAudioError.value = '';
  try {
    const res = await axios.post('/api/bot/settings', { localAudioEnabled: localAudioEnabled.value });
    if (typeof res.data?.localAudioEnabled !== 'boolean') throw new Error('Invalid local audio response');
    savedLocalAudio.value = localAudioEnabled.value = res.data.localAudioEnabled;
    void store.fetchProviders();
  } catch {
    localAudioEnabled.value = previous;
    localAudioError.value = 'Failed to save local audio setting. Restored previous value.';
  } finally {
    localAudioSaving.value = false;
  }
}

async function saveSavedQueuesEnabled() {
  try {
    const res = await axios.post('/api/bot/settings', { savedQueuesEnabled: savedQueuesEnabled.value });
    savedQueuesEnabled.value = res.data.savedQueuesEnabled ?? savedQueuesEnabled.value;
    store.savedQueuesEnabled = savedQueuesEnabled.value;
  } catch { /* ignore */ }
}

async function savePlayKeepsQueue() {
  try {
    const res = await axios.post('/api/bot/settings', { playKeepsQueue: playKeepsQueue.value });
    playKeepsQueue.value = res.data.playKeepsQueue ?? playKeepsQueue.value;
  } catch { /* ignore */ }
}

// Guest mode
const GUEST_FLAGS: { token: string; label: string }[] = [
  { token: 'addToQueue', label: 'Add to Queue' },
  { token: 'uploadLocalAudio', label: 'Upload Local Audio' },
  { token: 'playNext', label: 'Play Next' },
  { token: 'playNow', label: 'Play Now (keep queue)' },
  { token: 'skip', label: 'Skip Track' },
  { token: 'transport', label: 'Pause / Resume / Seek / Volume' },
  { token: 'removeClear', label: 'Remove / Clear Queue' },
  { token: 'playMode', label: 'Change Play Mode' },
  { token: 'playCollection', label: 'Play Playlist / Album' },
];
const guestMode = reactive<{ enabled: boolean; botsAll: boolean; selectedBotIds: string[]; permissions: Record<string, boolean> }>({
  enabled: false,
  botsAll: true,
  selectedBotIds: [],
  permissions: { addToQueue: true, uploadLocalAudio: false, playNext: false, playNow: false, skip: false, transport: false, removeClear: false, playMode: false, playCollection: false },
});
const guestLoaded = ref(false);
const guestSaving = ref(false);
const guestControlsDisabled = computed(() => !guestLoaded.value || guestSaving.value);
const guestMessage = ref<{ text: string; tone: 'ok' | 'warn' | 'info' } | null>(null);
let guestRevision = 0;

watch(guestMode, () => {
  if (!guestLoaded.value) return;
  guestRevision++;
  guestMessage.value = { tone: 'info', text: 'Unsaved guest settings changes' };
}, { flush: 'sync' });

function applyGuestModeFromServer(gm: any): boolean {
  if (typeof gm?.enabled !== 'boolean' ||
      !(gm.bots === 'all' || (Array.isArray(gm.bots) && gm.bots.every((id: unknown) => typeof id === 'string'))) ||
      !gm.permissions || typeof gm.permissions !== 'object' || Array.isArray(gm.permissions)) return false;
  guestMode.enabled = gm.enabled;
  guestMode.botsAll = gm.bots === 'all';
  guestMode.selectedBotIds = Array.isArray(gm.bots) ? [...gm.bots] : [];
  for (const f of GUEST_FLAGS) {
    guestMode.permissions[f.token] = gm.permissions[f.token] === true;
  }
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
    if (!applyGuestModeFromServer(res.data?.guestMode)) throw new Error('Invalid guest settings response');
    guestMessage.value = { tone: 'ok', text: 'Guest settings saved' };
  } catch {
    guestMessage.value = { tone: 'warn', text: 'Failed to save guest settings. Please retry.' };
  } finally {
    guestSaving.value = false;
  }
}

// Command permissions
const adminGroupsText = ref('');
const adminGroupsSaving = ref(false);

function applyAdminGroupsFromServer(groups: unknown) {
  if (Array.isArray(groups)) {
    adminGroupsText.value = groups.filter((g) => typeof g === 'number').join(', ');
  }
}

async function saveAdminGroups() {
  adminGroupsSaving.value = true;
  try {
    const res = await axios.post('/api/bot/settings', { adminGroups: parseGroupList(adminGroupsText.value) });
    applyAdminGroupsFromServer(res.data?.adminGroups);
    store.notify('Admin groups saved', 'info');
  } catch {
    store.notify('Failed to save admin groups', 'error');
  } finally {
    adminGroupsSaving.value = false;
  }
}

// Bot Profile config
interface ProfileConfig {
  avatarEnabled: boolean;
  descriptionEnabled: boolean;
  nicknameEnabled: boolean;
  awayStatusEnabled: boolean;
  channelDescEnabled: boolean;
  nowPlayingMsgEnabled: boolean;
}

const PROFILE_TOGGLES: ReadonlyArray<{
  key: keyof ProfileConfig;
  label: string;
  hint: string;
  warning: string | null;
}> = [
  { key: 'avatarEnabled', label: 'Sync Avatar', hint: 'Use current track cover art as bot avatar', warning: null },
  { key: 'descriptionEnabled', label: 'Sync Description', hint: 'Show current track in bot client description', warning: null },
  { key: 'nicknameEnabled', label: 'Sync Nickname', hint: 'Update bot nickname with current track title', warning: null },
  { key: 'awayStatusEnabled', label: 'Away Status When Idle', hint: 'Mark bot as Away when playback stops', warning: null },
  { key: 'channelDescEnabled', label: 'Update Channel Description', hint: 'Write Now Playing info into channel description', warning: 'Channel edit sound' },
  { key: 'nowPlayingMsgEnabled', label: 'Announce Now Playing', hint: 'Send a channel chat message on every track change', warning: 'Message sound' },
];

const profileConfigs = reactive<Record<string, ProfileConfig>>({});
const profileExpanded = reactive<Record<string, boolean>>({});
const profileLoadError = reactive<Record<string, string | null>>({});

async function loadProfileConfig(botId: string) {
  if (profileConfigs[botId]) return;
  profileLoadError[botId] = null;
  try {
    const res = await axios.get(`/api/player/${botId}/profile`);
    if (!res.data || typeof res.data !== 'object' || typeof res.data.avatarEnabled !== 'boolean') {
      profileLoadError[botId] = 'Unexpected response format';
      return;
    }
    profileConfigs[botId] = res.data;
  } catch (err: any) {
    profileLoadError[botId] = err?.response?.status === 404
      ? 'Bot is not loaded'
      : 'Failed to load profile settings';
  }
}

function toggleProfileExpanded(botId: string) {
  profileExpanded[botId] = !profileExpanded[botId];
  if (profileExpanded[botId]) loadProfileConfig(botId);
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

// Accent color
const accentSaving = ref(false);
const accentSaveError = ref('');
const guestSavedAccent = ref(readGuestAccent());
const accentDirty = computed(() => store.accentColor !==
  (session.isGuest.value ? guestSavedAccent.value : session.currentUser.value?.accentColor ?? DEFAULT_ACCENT));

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
  } catch (error) {
    accentSaveError.value = (error as Error).message;
  } finally {
    accentSaving.value = false;
  }
}

// Sidebar navigation
const settingsCategories = [
  { id: 'bots', title: 'Bots', summary: 'Instances, protocol & poke allow-lists', icon: 'mdi:robot-outline', description: 'Create and manage TeamSpeak bot instances, connection protocols, poke allow-lists, and presence.' },
  { id: 'network', title: 'Network & Proxy', summary: 'HTTP/SOCKS5 proxy & WebUI bind', icon: 'mdi:lan-connect', description: 'Configure centralized HTTP/SOCKS5 proxy routing for media fetches and local WebUI binding.' },
  { id: 'music', title: 'Music Sources', summary: 'Free sources & self-hosted libraries', icon: 'mdi:music-box-multiple-outline', description: 'Toggle built-in free audio sources and optionally connect Jellyfin or Subsonic.' },
  { id: 'playback', title: 'Playback & Audio', summary: 'Default source, ducking & behavior', icon: 'mdi:tune-variant', description: 'Configure default audio source, idle behavior, voice ducking, local audio, and saved queues.' },
  { id: 'commands', title: 'Commands', summary: 'Prefix & global admin groups', icon: 'mdi:console-line', description: 'Review chat/poke command rules and configure global admin Server Group IDs.' },
  { id: 'access', title: 'Users & Access', summary: 'Members, temp DJ & guest access', icon: 'mdi:shield-account-outline', description: 'Manage WebUI user accounts, permissions, temporary DJ grants, and guest access.' },
  { id: 'account', title: 'Account', summary: 'Profile, password & API keys', icon: 'mdi:account-circle-outline', description: 'View account details, update your password, and manage personal REST API keys.' },
  { id: 'appearance', title: 'Appearance', summary: 'Theme mode & accent color', icon: 'mdi:palette-outline', description: 'Customize light/dark theme and accent colors.' },
  { id: 'audit', title: 'Audit Log', summary: 'Security & admin activity log', icon: 'mdi:clipboard-text-clock-outline', description: 'Review account and permission changes.' },
] as const;
type SettingsCategoryId = typeof settingsCategories[number]['id'];
const categoryHeader = ref<HTMLElement | null>(null);
const visibleCategories = computed(() => settingsCategories.filter((category) => {
  if (session.isGuest.value) return category.id === 'appearance';
  if (category.id === 'bots' || category.id === 'network') return can('bot.manage');
  if (category.id === 'music') return can('platform.auth') || can('bot.manage');
  if (category.id === 'playback') return can('bot.manage') || can('quality');
  if (category.id === 'access' || category.id === 'audit') return session.isAdmin.value;
  return true;
}));
const activeCategory = ref<SettingsCategoryId>(visibleCategories.value[0]!.id);
const currentCategory = computed(() => visibleCategories.value.find((c) => c.id === activeCategory.value) ?? visibleCategories.value[0]!);
watch(visibleCategories, (categories) => {
  if (!categories.some((c) => c.id === activeCategory.value)) activeCategory.value = categories[0]!.id;
});
async function selectCategory(id: SettingsCategoryId) {
  activeCategory.value = id;
  await nextTick();
  categoryHeader.value?.focus({ preventScroll: true });
}

// Own password change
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
  if (ownPw.new.length < 8) {
    ownPwError.value = 'New password must be at least 8 characters';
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
    ownPw.old = '';
    ownPw.new = '';
    ownPw.confirm = '';
    ownPwSuccess.value = 'Password updated';
  } catch (e) {
    ownPwError.value = (e as Error).message;
  } finally {
    changingOwnPw.value = false;
  }
}

// Users
interface UserListEntry { id: string; username: string; createdAt: number; role: 'admin' | 'member' }
const userList = ref<UserListEntry[]>([]);
const userLoadError = ref('');
const userMutationError = ref('');
const newUser = reactive({ username: '', password: '', role: 'member' as 'admin' | 'member' });
const creatingUser = ref(false);
const resetTarget = ref<UserListEntry | null>(null);
const resetPassword = ref('');
const resetError = ref('');
const resettingPw = ref(false);
const changingRoleId = ref<string | null>(null);

function isLastAdmin(u: UserListEntry): boolean {
  if (u.role !== 'admin') return false;
  return userList.value.filter((x) => x.role === 'admin').length <= 1;
}

async function onToggleRole(u: UserListEntry) {
  const newRole = u.role === 'admin' ? 'member' : 'admin';
  if (!confirm(`Change ${u.username}'s role to ${newRole === 'admin' ? 'Admin' : 'Member'}?`)) return;
  userMutationError.value = '';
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

async function loadUsers() {
  userLoadError.value = '';
  try {
    const res = await fetch('/api/users');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    userList.value = body.users ?? [];
  } catch (e) {
    userLoadError.value = (e as Error).message;
  }
}

async function onCreateUser() {
  userMutationError.value = '';
  creatingUser.value = true;
  try {
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: newUser.username, password: newUser.password, role: newUser.role }),
    });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    newUser.username = '';
    newUser.password = '';
    newUser.role = 'member';
    await loadUsers();
  } catch (e) {
    userMutationError.value = (e as Error).message;
  } finally {
    creatingUser.value = false;
  }
}

async function onDeleteUser(u: UserListEntry) {
  if (!confirm(`Delete user "${u.username}"?`)) return;
  userMutationError.value = '';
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
  if (!resetTarget.value) return;
  if (resetPassword.value.length < 8) {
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
  } catch (e) {
    resetError.value = (e as Error).message;
  } finally {
    resettingPw.value = false;
  }
}

// API Keys
interface ApiKeyEntry { id: string; name: string; keyPrefix: string; createdAt: number; lastUsedAt: number | null }
const apiKeyList = ref<ApiKeyEntry[]>([]);
const apiKeyLoadError = ref('');
const apiKeyMutationError = ref('');
const newApiKeyName = ref('');
const creatingApiKey = ref(false);
const createdKey = ref<{ key: ApiKeyEntry; rawKey: string } | null>(null);
const keyCopied = ref(false);

async function loadApiKeys() {
  apiKeyLoadError.value = '';
  try {
    const res = await fetch('/api/keys');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    apiKeyList.value = body.keys ?? [];
  } catch (e) {
    apiKeyLoadError.value = (e as Error).message;
  }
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
  if (!confirm(`Revoke API key "${k.name}"? Integrations using it will stop working immediately.`)) return;
  apiKeyMutationError.value = '';
  try {
    const res = await fetch(`/api/keys/${k.id}`, { method: 'DELETE' });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    await loadApiKeys();
  } catch (e) {
    apiKeyMutationError.value = (e as Error).message;
  }
}

async function copyCreatedKey() {
  if (!createdKey.value) return;
  const text = createdKey.value.rawKey;
  try {
    await navigator.clipboard.writeText(text);
    keyCopied.value = true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      keyCopied.value = document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
  }
}

// Per-user permissions
const CAPABILITIES: { token: string; label: string }[] = [
  { token: 'player.control', label: 'Playback Control' },
  { token: 'player.queue', label: 'Queue Management' },
  { token: 'bot.manage', label: 'Bot Management' },
  { token: 'platform.auth', label: 'Source Credentials' },
  { token: 'quality', label: 'Audio Quality' },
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
  permError.value = '';
  permLoading.value = true;
  permDraft.capabilities = [];
  permDraft.botsAll = true;
  permDraft.selectedBotIds = [];
  try {
    const res = await fetch(`/api/users/${u.id}/permissions`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    permDraft.capabilities = Array.isArray(body.capabilities) ? [...body.capabilities] : [];
    if (body.bots === 'all') {
      permDraft.botsAll = true;
      permDraft.selectedBotIds = [];
    } else {
      permDraft.botsAll = false;
      permDraft.selectedBotIds = Array.isArray(body.bots) ? [...body.bots] : [];
    }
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
  } catch (e) {
    permError.value = (e as Error).message;
  } finally {
    permSaving.value = false;
  }
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Audit log
interface AuditEntry {
  id: number;
  timestamp: number;
  actorId: string | null;
  actorUsername: string | null;
  targetUserId: string | null;
  targetUsername: string | null;
  action: string;
}

const auditEntries = ref<AuditEntry[]>([]);
const auditLoadError = ref('');
const auditLoading = ref(false);

async function loadAudit() {
  auditLoadError.value = '';
  auditLoading.value = true;
  try {
    const res = await fetch('/api/audit?limit=100');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    auditEntries.value = body.entries ?? [];
  } catch (e) {
    auditLoadError.value = (e as Error).message;
  } finally {
    auditLoading.value = false;
  }
}

function formatDateTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function describeAction(e: AuditEntry): string {
  const target = e.targetUsername ?? e.targetUserId ?? '—';
  switch (e.action) {
    case 'admin.first_created': return `Created initial admin ${target}`;
    case 'user.created': return `Created user ${target}`;
    case 'user.deleted': return `Deleted user ${target}`;
    case 'user.password_reset': return `Reset password for ${target}`;
    case 'user.password_changed': return 'Changed own password';
    case 'user.role_changed': return `Changed role for ${target}`;
    case 'user.permissions_changed': return `Updated permissions for ${target}`;
    case 'user.dj_granted': return `Granted temporary DJ to ${target}`;
    case 'user.dj_revoked': return `Revoked temporary DJ from ${target}`;
    case 'api_key.created': return `${target} created an API key`;
    case 'api_key.deleted': return `${target} revoked an API key`;
    default: return `${e.action} -> ${target}`;
  }
}

function auditActionClass(action: string): string {
  if (action === 'user.deleted') return 'audit-action-danger';
  if (action === 'user.password_reset' || action === 'user.password_changed' || action === 'api_key.deleted') return 'audit-action-warn';
  return 'audit-action-ok';
}

onMounted(() => {
  if (session.isGuest.value) return;
  store.fetchBots();
  checkAuthStatus();
  loadQuality();
  loadGlobalSettings();
  loadApiKeys();
  if (session.isAdmin.value) {
    loadUsers();
    loadAudit();
  }
});
</script>

<style lang="scss" scoped>
.accent-setting { margin-top: 24px; padding-top: 24px; border-top: 1px solid var(--border-color); }
.accent-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
.accent-title svg { font-size: 18px; color: var(--text-secondary); }
.accent-hint { margin: 8px 0 16px; font-size: 12px; line-height: 1.6; color: var(--text-secondary); }
.accent-presets { display: flex; gap: 10px; flex-wrap: wrap; }
.accent-preset {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 10px; min-width: 68px; border: 1px solid transparent;
  border-radius: var(--radius-md); background: transparent;
  color: var(--text-secondary); font-size: 12px; cursor: pointer;
  &:hover { background: var(--hover-bg); }
  &.selected { border-color: var(--color-primary); background: var(--color-primary-10); color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
}
.accent-swatch { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; font-size: 20px; border: 1px solid var(--border-color); }
.accent-custom { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; margin-top: 20px; }
.accent-reset { font-size: 12px; color: var(--text-secondary); padding: 8px 0; cursor: pointer; &:hover { color: var(--text-primary); } }
.accent-feedback { margin: 12px 0 0; font-size: 12px; color: var(--text-tertiary); &.invalid { color: #e26a6a; } }
.accent-save-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 20px; font-size: 12px; color: var(--text-secondary); }
.accent-save-row button:disabled { opacity: 0.5; cursor: default; }

.settings-page {
  overflow-anchor: none;
  max-width: 1240px;
  margin: 0 auto;
}

.settings-header { margin-bottom: 28px; }
.settings-eyebrow {
  margin-bottom: 8px;
  color: var(--text-tertiary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 1px;
}
.settings-intro {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.6;
}
.settings-layout {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 32px;
  align-items: start;
}
.settings-sidebar {
  position: sticky;
  top: calc(var(--navbar-height) + 24px);
  max-height: calc(100dvh - var(--navbar-height) - var(--player-height) - 48px);
  overflow-y: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
}
.settings-nav-label {
  padding: 8px 12px 12px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-tertiary);
  letter-spacing: 1px;
}
.settings-nav { display: flex; flex-direction: column; gap: 4px; }
.settings-nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);

  &:hover { background: var(--hover-bg); color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
  &.active {
    background: var(--color-primary-10);
    border-color: var(--color-primary-15);
    color: var(--color-primary);
    .settings-nav-description { color: var(--text-secondary); }
    .settings-nav-arrow { opacity: 1; }
  }
}
.settings-nav-icon { font-size: 22px; flex-shrink: 0; }
.settings-nav-copy { display: flex; flex: 1; flex-direction: column; min-width: 0; gap: 5px; }
.settings-nav-title { font-size: 14px; font-weight: 600; }
.settings-nav-description { font-size: 11px; line-height: 1.5; color: var(--text-tertiary); }
.settings-nav-arrow { font-size: 18px; opacity: 0; flex-shrink: 0; }
.settings-content { min-width: 0; }
.category-header {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 4px 0 24px;
  margin-bottom: 24px;
  border-bottom: 1px solid var(--border-color);
  scroll-margin-top: calc(var(--navbar-height) + 24px);
  outline: none;

  h2 { font-size: 22px; font-weight: 700; margin: 0; }
  p { margin: 6px 0 0; font-size: 13px; color: var(--text-secondary); line-height: 1.6; }
}
.category-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 48px;
  height: 48px;
  font-size: 25px;
  border-radius: 12px;
  background: var(--color-primary-10);
  color: var(--color-primary);
}

@media (max-width: 1100px) and (min-width: 769px) {
  .settings-layout { grid-template-columns: 230px minmax(0, 1fr); gap: 24px; }
  .settings-nav-item { gap: 8px; padding: 10px 8px; }
}
@media (max-width: 768px) {
  .settings-header { margin-bottom: 20px; }
  .settings-layout { grid-template-columns: minmax(0, 1fr); gap: 24px; }
  .settings-sidebar { position: static; max-height: none; padding: 8px; overflow: hidden; }
  .settings-nav-label { padding: 4px 8px 10px; }
  .settings-nav {
    flex-direction: row;
    overflow-x: auto;
    padding: 2px 2px 6px;
    scrollbar-width: none;
    &::-webkit-scrollbar { display: none; }
  }
  .settings-nav-item { flex: 0 0 auto; width: auto; gap: 8px; padding: 10px 12px; }
  .settings-nav-title { white-space: nowrap; }
  .settings-nav-description, .settings-nav-arrow { display: none; }
  .settings-nav-icon { font-size: 19px; }
  .category-header {
    gap: 12px;
    padding-bottom: 20px;
    margin-bottom: 20px;
    scroll-margin-top: calc(var(--navbar-height) + 136px);
  }
  .category-header h2 { font-size: 20px; }
}

.back-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  opacity: 0.7;
  margin-bottom: 16px;
  transition: opacity var(--transition-fast);
  &:hover { opacity: 1; }
}

.page-title {
  font-size: 28px;
  font-weight: 800;
  margin-bottom: 0;
}

.settings-section {
  margin-bottom: 20px;
  padding: 24px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
}

.section-title {
  font-size: 18px;
  font-weight: 700;
  margin-bottom: 16px;
}

.subsection-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 12px;
  margin-top: 16px;
}

.setting-row {
  margin-bottom: 16px;
}

.setting-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 500;
  margin-bottom: 8px;
}

.setting-icon {
  font-size: 18px;
  opacity: 0.6;
}

.theme-options { display: flex; flex-wrap: wrap; gap: 6px; }
.theme-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 20px;
  background: var(--hover-bg);
  border-radius: var(--radius-md);
  font-size: 13px;
  font-weight: 600;
  transition: all var(--transition-fast);
  &:hover { background: var(--color-primary); color: var(--color-on-primary); }
  &[aria-pressed='true'] { background: var(--color-primary-15); color: var(--color-primary); box-shadow: inset 0 0 0 1px var(--color-primary); }
}

// Bot management
.bot-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bot-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  background: var(--hover-bg);
  border-radius: var(--radius-md);
}

.bot-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.bot-name {
  font-size: 14px;
  font-weight: 500;
}

.bot-status {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--border-color);
  color: var(--text-tertiary);
  &.online {
    background: var(--color-primary-15);
    color: var(--color-primary);
  }
  &.playing {
    background: var(--color-online-15);
    color: var(--color-online);
  }
  &.paused {
    background: var(--color-paused-15);
    color: var(--color-paused);
  }
}

// Account cards
.account-card {
  margin-bottom: 20px;
  padding: 20px;
  background: var(--hover-bg);
  border-radius: var(--radius-md);
}

.account-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}

.account-icon {
  font-size: 28px;
  color: var(--color-primary);

  &.jellyfin-icon {
    color: var(--brand-jellyfin);
  }
}

.account-name {
  font-size: 15px;
  font-weight: 600;
}

.account-status {
  font-size: 12px;
  color: var(--text-tertiary);
  &.logged { color: var(--color-online); }
}

.login-methods {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}

.login-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 500;
  transition: all var(--transition-fast);

  &:hover { border-color: var(--color-primary); color: var(--color-primary); }
  &.active {
    background: var(--color-primary-10);
    border-color: var(--color-primary);
    color: var(--color-primary);
  }
  &:disabled { opacity: 0.5; cursor: not-allowed; }
}

// QR code
.qr-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px 0;
}

.qr-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 14px;
}

.qr-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.qr-image {
  width: 200px;
  height: 200px;
  border-radius: var(--radius-md);
  border: 2px solid var(--border-color);
}

.qr-status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
  padding: 8px 16px;
  border-radius: var(--radius-sm);
  background: var(--bg-card);

  &.scanned { color: #ff9800; background: rgba(255, 152, 0, 0.1); }
  &.confirmed { color: #4caf50; background: rgba(76, 175, 80, 0.1); }
  &.expired { color: #f44336; background: rgba(244, 67, 54, 0.1); }
}

.btn-link {
  color: var(--color-primary);
  font-size: 13px;
  font-weight: 600;
  text-decoration: underline;
  margin-left: 8px;
}

// Cookie section
.cookie-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.btn-save {
  align-self: flex-end;
}

// --- Shared settings card controls ---


.account-status {
  &.tone-ok { color: var(--color-online); }
  &.tone-warn { color: var(--color-paused); }
  &.tone-off { color: var(--text-tertiary); }
}

.svc-toggle { padding-top: 0; margin-bottom: 4px; }
.svc-row { margin-top: 4px; }
.subsonic-fields { border: 0; margin: 0; padding: 0; min-inline-size: 0; }

.svc-btn-group {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.svc-choice {
  padding: 8px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition-fast);

  &:hover { border-color: var(--color-primary); color: var(--color-primary); }
  &.active {
    background: var(--color-primary-10);
    border-color: var(--color-primary);
    color: var(--color-primary);
  }
}

.svc-secret-hint {
  margin-left: 8px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-tertiary);
  &.set { color: var(--color-online); }
}

.svc-actions {
  display: flex;
  gap: 10px;
  margin-top: 8px;
}


.svc-message {
  margin: 10px 0 0;
  font-size: 13px;
  &.tone-ok { color: var(--color-online); }
  &.tone-warn { color: #e26a6a; }
}

// Shared
.form-row {
  display: flex;
  gap: 8px;
}

.input {
  flex: 1;
  padding: 10px 14px;
  background: var(--hover-bg);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  outline: none;
  &:focus { border-color: var(--color-primary); }
  &.disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.input-sm { max-width: 80px; }

// The default-source picker holds full source names, so it needs
// more room than the 80px .input-sm cap.
.default-source-select {
  max-width: none;
  flex: 0 0 160px;
}

.textarea {
  width: 100%;
  padding: 10px 14px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  outline: none;
  resize: vertical;
  &:focus { border-color: var(--color-primary); }
}

.quality-options {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.quality-btn {
  padding: 12px;
  background: var(--hover-bg);
  border: 2px solid transparent;
  border-radius: var(--radius-md);
  text-align: center;
  transition: all var(--transition-fast);
  cursor: pointer;

  &:hover { border-color: var(--border-color); }
  &.active {
    border-color: var(--color-primary);
    background: var(--color-primary-10);
  }
}

.quality-name {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 2px;
}

.quality-desc {
  font-size: 11px;
  color: var(--text-tertiary);
}

.prefix-input-wrap {
  display: flex;
  gap: 8px;
  align-items: center;
}

.btn-primary {
  padding: 10px 20px;
  background: var(--color-primary);
  color: var(--color-on-primary);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  transition: transform var(--transition-fast);
  &:hover { transform: scale(1.02); }
  &:active { transform: scale(0.98); }
}

.btn-sm {
  padding: 6px 14px;
  background: var(--hover-bg);
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 600;
  transition: all var(--transition-fast);
  &:hover { background: var(--color-primary); color: var(--color-on-primary); }
}

.btn-edit {
  padding: 6px 8px;
  font-size: 14px;
}

.btn-delete {
  padding: 6px 8px;
  font-size: 14px;
  &:hover { background: #f44336; color: white; }
}

.btn-secondary {
  padding: 10px 20px;
  background: var(--hover-bg);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 600;
}

.bot-actions {
  display: flex;
  gap: 6px;
  align-items: center;
}

.create-bot {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--border-color);
}

.create-instance-layout {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr);
  gap: 28px;
  align-items: start;
}

.create-instance-avatar {
  padding: 18px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
  text-align: center;
  .create-avatar-title { margin-bottom: 18px; font-size: 13px; font-weight: 600; }
  .create-avatar-title span { margin-left: 4px; font-size: 11px; font-weight: 400; color: var(--text-tertiary); }
  :deep(.avatar-upload) { align-items: center; gap: 12px; }
  :deep(.preview) { width: 120px; height: 120px; border: 1px solid var(--border-color); }
  :deep(.preview.empty svg) { font-size: 64px; }
  :deep(.hint) { font-size: 11px; line-height: 1.6; }
}

.create-instance-fields { min-width: 0; }
.create-field-section {
  margin-bottom: 22px;
  h4 { margin: 0 0 12px; font-size: 13px; font-weight: 600; }
  .form-group { min-width: 0; margin: 0; }
  .input { width: 100%; min-width: 0; box-sizing: border-box; }
}
.create-field-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 16px; }
.create-server-grid { grid-template-columns: minmax(0, 1fr) 100px; }
.create-field-wide { grid-column: 1 / -1; }
.create-field-hint { margin: 8px 0 0; font-size: 11px; color: var(--text-tertiary); }
.create-instance-actions { display: flex; justify-content: flex-end; padding-top: 16px; border-top: 1px solid var(--border-color); }

@media (max-width: 1100px) and (min-width: 769px) {
  .create-instance-layout { grid-template-columns: 144px minmax(0, 1fr); gap: 20px; }
  .create-field-grid { grid-template-columns: minmax(0, 1fr); }
  .create-server-grid { grid-template-columns: minmax(0, 1fr) 90px; }
}

@media (max-width: 600px) {
  .create-instance-layout { grid-template-columns: minmax(0, 1fr); gap: 22px; }
  .create-instance-avatar { justify-self: start; width: 168px; box-sizing: border-box; }
  .create-field-grid { grid-template-columns: minmax(0, 1fr); }
  .create-server-grid { grid-template-columns: minmax(0, 1fr) 86px; gap: 12px; }
}

.form-group {
  margin-bottom: 12px;
  label {
    display: block;
    font-size: 12px;
    font-weight: 600;
    margin-bottom: 4px;
    opacity: 0.7;
  }
}

.edit-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
}

.edit-modal {
  background: var(--bg-secondary);
  border-radius: var(--radius-lg);
  padding: 28px;
  width: 480px;
  max-width: 90vw;
  max-height: 80vh;
  overflow-y: auto;
}

.modal-title {
  font-size: 20px;
  font-weight: 700;
  margin-bottom: 20px;
}

.modal-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
  margin-top: 20px;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

// --- Bot Profile section ---
.profile-section-hint {
  font-size: 13px;
  color: var(--text-secondary);
  margin: -8px 0 16px;
  line-height: 1.5;
}

// --- Music account pool (admin) ---
.pool-wrap {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px dashed var(--border-color);
}

.pool-title {
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 4px;
}

.pool-hint {
  font-size: 12px;
  color: var(--text-tertiary);
  line-height: 1.5;
  margin-bottom: 8px;
}

.empty-hint {
  font-size: 13px;
  color: var(--text-tertiary);
  padding: 12px;
}

.profile-bot-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.profile-bot {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.profile-bot-header {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  background: transparent;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
  transition: background var(--transition-fast);

  &:hover { background: var(--hover-bg); }
  &.expanded { background: var(--hover-bg); }
}

.profile-bot-name {
  flex: 1;
  text-align: left;
}

.profile-toggles {
  display: flex;
  flex-direction: column;
  padding: 0 16px 8px;
  border-top: 1px solid var(--border-color);
}

.profile-loading {
  padding: 16px 0;
  font-size: 13px;
  color: var(--text-tertiary);
  text-align: center;
}

.profile-error {
  color: #ef4444;

  .btn-link {
    margin-left: 8px;
    font-size: 13px;
    color: var(--color-primary);
    text-decoration: underline;
    background: transparent;
    cursor: pointer;
  }
}

.profile-toggle {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border-color);
  cursor: pointer;

  &:last-child { border-bottom: none; }
}

.profile-toggle-text {
  flex: 1;
  min-width: 0;
}

.profile-toggle-label {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  line-height: 1.3;
}

.profile-warn-tag {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 6px;
  background: var(--color-paused-15);
  color: var(--color-paused);
  border-radius: var(--radius-xs);
  white-space: nowrap;
}

.profile-toggle-hint {
  font-size: 12px;
  color: var(--text-tertiary);
  margin-top: 4px;
  line-height: 1.4;
}

.profile-toggle-switch {
  flex-shrink: 0;
  appearance: none;
  -webkit-appearance: none;
  width: 40px;
  height: 22px;
  border-radius: 999px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  position: relative;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
  margin: 0;

  &::before {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--text-secondary);
    transition: transform var(--transition-fast), background var(--transition-fast);
  }

  &:checked {
    background: var(--color-primary);
    border-color: var(--color-primary);

    &::before {
      transform: translateX(18px);
      background: white;
    }
  }
}

.profile-toggle-static {
  cursor: default;
  align-items: flex-start;
}

// Standalone toggle inside behavior settings (not part of a bordered list)
.behavior-toggle {
  border-bottom: none;
  padding-top: 4px;
}

.voice-ducking-volume {
  padding: 4px 0 14px;
}

.voice-ducking-hint {
  font-size: 12px;
  color: var(--text-tertiary);
  margin-top: 4px;
  line-height: 1.4;
  font-weight: 400;
}

.voice-ducking-controls {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.voice-ducking-range {
  flex: 1 1 240px;
  min-width: 160px;
  accent-color: var(--color-primary);
  cursor: pointer;
}

.voice-ducking-unit {
  font-size: 13px;
  opacity: 0.7;
}

.voice-ducking-message {
  margin: 8px 0 0;
  font-size: 12px;

  &.tone-ok { color: var(--color-online); }
  &.tone-warn { color: #e26a6a; }
}

@media (max-width: 768px) {
  .profile-bot-header {
    padding: 14px 12px;
    font-size: 15px;
  }

  .profile-toggles {
    padding: 0 12px 6px;
  }

  .profile-toggle {
    gap: 12px;
    padding: 14px 0;
  }

  .profile-toggle-switch {
    width: 44px;
    height: 24px;

    &::before {
      width: 18px;
      height: 18px;
    }
    &:checked::before {
      transform: translateX(20px);
    }
  }

  .voice-ducking-controls {
    align-items: stretch;
    flex-direction: column;
    gap: 10px;
  }

  .voice-ducking-range {
    flex-basis: auto;
    width: 100%;
  }
}

// --- User Management ---
.user-list { display: flex; flex-direction: column; gap: 8px; }
.user-item {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px; background: var(--bg-secondary); border-radius: var(--radius-sm);
}
.user-info { display: flex; flex-direction: column; gap: 4px; }
.user-name { font-weight: 500; color: var(--text-primary); display: flex; align-items: center; gap: 8px; }
.user-self-badge {
  font-size: 11px; padding: 2px 6px; border-radius: 4px;
  background: var(--color-primary); color: var(--color-on-primary);
}
.user-created { font-size: 12px; color: var(--text-secondary); }
.user-actions { display: flex; gap: 8px; }
.user-add-form {
  display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap;
}
.user-add-form .input { flex: 1; min-width: 140px; }
.user-empty, .user-error { font-size: 12px; color: var(--text-secondary); padding: 8px 0; }
.user-error { color: #e26a6a; }
.apikey-hint { font-size: 12px; color: var(--text-secondary); margin: 0 0 10px; line-height: 1.6; }
.apikey-hint code { background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 4px; padding: 1px 4px; }
.apikey-meta { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--text-secondary); margin-top: 2px; }
.apikey-prefix { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.apikey-raw-row { display: flex; gap: 8px; align-items: center; }
.apikey-raw {
  flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; word-break: break-all; padding: 8px;
  background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 6px;
  user-select: all;
}
.apikey-copied { font-size: 12px; color: var(--color-primary); margin: 6px 0 0; }
.modal-hint { color: var(--text-secondary); font-size: 12px; margin: 0 0 8px; }
.form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 8px; }

.audit-refresh-btn {
  margin-left: 10px;
  border: 0; background: transparent;
  color: var(--text-secondary); cursor: pointer;
  display: inline-flex; align-items: center;
  font-size: 16px;
  &:hover { color: var(--text-primary); }
  &:disabled { opacity: 0.5; cursor: progress; }
}
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

.audit-list {
  display: flex; flex-direction: column;
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  max-height: 480px;
  overflow-y: auto;
}
.audit-row {
  display: grid;
  grid-template-columns: 170px 120px 1fr;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color);
  font-size: 13px;
  &:last-child { border-bottom: 0; }
}
.audit-time {
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
  font-size: 12px;
  white-space: nowrap;
}
.audit-actor {
  color: var(--text-primary);
  font-weight: 500;
}
.audit-action { color: var(--text-primary); }
.audit-action-ok      { color: var(--text-primary); }
.audit-action-warn    { color: #d3a44b; }
.audit-action-danger  { color: #e26a6a; }

@media (max-width: 640px) {
  .audit-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}

.user-role-badge {
  font-size: 11px; padding: 2px 6px; border-radius: 4px; margin-left: 6px;
  font-weight: 500;
}
.role-admin { background: rgba(99, 145, 226, 0.18); color: #6391e2; }
.role-member { background: rgba(150, 150, 150, 0.18); color: var(--text-secondary); }
.user-role-select { flex: 0 0 110px; }

.user-row-wrap { display: flex; flex-direction: column; gap: 0; }
.perm-admin-label { font-size: 12px; color: var(--text-secondary); align-self: center; }
.perm-editor {
  margin-top: -2px;
  padding: 12px;
  background: var(--bg-secondary);
  border-radius: var(--radius-sm);
  border-top: 1px solid var(--border-color);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.perm-group { display: flex; flex-direction: column; gap: 8px; }
.perm-group-title { font-size: 13px; font-weight: 500; color: var(--text-primary); }
.perm-checks { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.perm-bots { padding-left: 16px; }
.perm-check {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 13px; color: var(--text-secondary); cursor: pointer;
}
.perm-check input { cursor: pointer; }

// --- Account section (own password change) ---
.account-info-card {
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px; background: var(--bg-secondary); border-radius: var(--radius-sm);
  margin-bottom: 12px;
}
.account-row {
  display: flex; justify-content: space-between; align-items: center;
  font-size: 13px;
}
.account-label { color: var(--text-secondary); }
.account-value { color: var(--text-primary); font-weight: 500; }
.change-pw-form {
  display: flex; flex-direction: column; gap: 8px;
  max-width: 360px;
}
.change-pw-form .input { width: 100%; }
.change-pw-form button { align-self: flex-start; }
.user-success { color: #4caf7a; font-size: 13px; margin: 4px 0 0; }
.restart-banner {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: rgba(234, 179, 8, 0.14);
  border: 1px solid rgba(234, 179, 8, 0.45);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.5;
  display: flex;
  align-items: center;
  gap: 8px;
}
.proxy-clear-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}
.source-check-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 14px;
}
</style>
