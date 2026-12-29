<!--
  HD Character Creator 2 — Vite + Vue 3 + TypeScript + Babylon.js 9.x.
  Built on Virtual Pro Grappler's Configuration Menus design language
  (`src/ui/configuration-menus/`) with full 2009/2010 custom part compositing,
  SvR 2008/2009/2010 roster parts, mascot suits, posing, 5 shading modes,
  VPG Rig 2.0 (71/73-bone) re-skinning, PNG capture, and GLB export.
-->
<template>
  <ConfigScreenShell
    aria-label="HD Character Creator 2"
    screen-class="c2-screen"
    :toast-message="toastMessage"
    :toast-error="toastError"
  >
    <!-- Boot error fallback -->
    <div v-if="bootError" class="c2-error" role="alert">
      <h2>HD CHARACTER CREATOR 2 COULD NOT START</h2>
      <p>{{ bootError }}</p>
      <ConfigMenuBar active @click="exitCreator">BACK TO MENU</ConfigMenuBar>
    </div>

    <template v-else>
      <!-- Right-side persistent purple wireframe 3D preview booth -->
      <ConfigPreviewBooth
        layout="split-right"
        :center-x="500"
        :loading="!stageReady || loadingParts"
        :loading-label="loadingLabel"
      >
        <canvas
          ref="stageCanvas"
          class="stage-canvas"
          aria-label="3D Wrestler preview. Drag to orbit, scroll to zoom."
        />

        <template #hud-controls>
          <div class="c2-stage-controls" @mousedown.prevent>
            <div class="c2-btn-group" role="group" aria-label="Camera">
              <button
                type="button"
                class="c2-hud-btn"
                :aria-pressed="camMode === 'body'"
                @click="setCamMode('body')"
              >
                FULL
              </button>
              <button
                type="button"
                class="c2-hud-btn"
                :aria-pressed="camMode === 'face'"
                @click="setCamMode('face')"
              >
                FACE
              </button>
            </div>

            <div class="c2-btn-group" role="group" aria-label="Shading">
              <button
                v-for="v in VIEWS"
                :key="v.id"
                type="button"
                class="c2-hud-btn"
                :aria-pressed="view === v.id"
                @click="setView(v.id)"
              >
                {{ v.label }}
              </button>
            </div>
          </div>
        </template>

        <template #hud-bottom>
          <span v-if="stats" class="c2-pill">VPG RIG 2.0 &middot; {{ stats.bones }} BONES</span>
          <span class="c2-pill c2-pill--name">{{ state.name || "WRESTLER" }}</span>
          <span class="c2-pill c2-pill--dim">{{ billingText }}</span>
          <span v-if="stats" class="c2-pill c2-pill--dim">{{ stats.meshes }}M &middot; {{ stats.triangles }}T</span>
        </template>
      </ConfigPreviewBooth>

      <!-- Top-left VPG Breadcrumb Header + top-right BACK bar -->
      <ConfigBreadcrumbHeader
        top="SETTINGS"
        second="HD CHARACTER CREATOR 2"
        :third="activeTabLabel"
        @back="exitCreator"
      />

      <!-- Left-side VPG-styled Creator Panel -->
      <section class="c2-panel" aria-label="HD Character Creator 2 controls">
        <!-- Wrestler Name Bar -->
        <div class="c2-name-bar">
          <input
            v-model="state.name"
            class="c2-name-input"
            maxlength="28"
            spellcheck="false"
            autocomplete="off"
            aria-label="Wrestler name"
            placeholder="WRESTLER NAME"
            @focus="typing = true"
            @blur="typing = false"
            @input="persistCurrent()"
          />
          <span class="c2-billing">{{ billingText }}</span>
        </div>

        <!-- Tabs -->
        <nav class="c2-tabs" role="tablist" aria-label="Creator sections">
          <button
            v-for="t in TABS"
            :key="t.id"
            type="button"
            role="tab"
            class="c2-tab"
            :aria-selected="tab === t.id"
            @click="selectTab(t.id)"
          >
            {{ t.label }}
          </button>
        </nav>

        <!-- Active Tab Content -->
        <div ref="panelBody" class="c2-body" role="tabpanel">
          <!-- ==================== ROSTER TAB ==================== -->
          <template v-if="tab === 'roster' && catalog">
            <div v-if="savedList.length" class="c2-section">
              <h3 class="c2-heading">SAVED WRESTLERS</h3>
              <div class="c2-saved-list">
                <div v-for="(entry, idx) in savedList" :key="`${entry.name}-${idx}`" class="c2-saved-row">
                  <button type="button" class="c2-bar-btn c2-bar-btn--grow" @click="loadSaved(entry)">
                    {{ entry.name }}
                  </button>
                  <button
                    type="button"
                    class="c2-bar-btn c2-bar-btn--danger"
                    :aria-label="`Delete ${entry.name}`"
                    @click="deleteSaved(idx)"
                  >
                    DEL
                  </button>
                </div>
              </div>
            </div>

            <div class="c2-toolbar">
              <input
                v-model="rosterQuery"
                type="search"
                class="c2-search"
                placeholder="FIND A WRESTLER..."
                aria-label="Find a wrestler"
                @focus="typing = true"
                @blur="typing = false"
              />
              <button type="button" class="c2-bar-btn c2-bar-btn--accent" @click="startNew">NEW</button>
              <button type="button" class="c2-bar-btn" @click="triggerOpenFile">OPEN</button>
              <input ref="fileInput" type="file" accept=".json" class="c2-sr-only" @change="onOpenFile" />
            </div>

            <template v-for="year in YEARS" :key="year">
              <div v-if="filteredRoster(year).length" class="c2-section">
                <h3 class="c2-heading">SVR {{ year }} ROSTER</h3>
                <div class="c2-grid c2-grid--big">
                  <button
                    v-for="r in filteredRoster(year)"
                    :key="r.id"
                    type="button"
                    class="c2-tile c2-tile--roster"
                    :aria-pressed="state.body.src === r.id && state.head.src === r.id"
                    @click="pickRoster(r.id)"
                  >
                    <img v-if="thumbOf(r.id)" :src="thumbOf(r.id)!" alt="" loading="lazy" />
                    <span class="c2-tile__label">{{ r.name }}</span>
                  </button>
                </div>
              </div>
            </template>

            <p v-if="!totalFilteredRoster" class="c2-empty">
              NO WRESTLERS MATCH &ldquo;{{ rosterQuery }}&rdquo;.
            </p>
          </template>

          <!-- ==================== HEAD TAB ==================== -->
          <template v-else-if="tab === 'head' && catalog">
            <!-- Skin tone works on EVERY face (custom 2010, custom 2009, AND all 102 roster faces!) -->
            <h3 class="c2-heading">SKIN TONE</h3>
            <div class="c2-color-row" role="group" aria-label="Skin tone">
              <button type="button" class="c2-chip" :aria-pressed="!state.skin" @click="setSkin(null)">ORIG</button>
              <button
                v-for="c in SKIN_COLOURS"
                :key="c"
                type="button"
                class="c2-swatch"
                :style="{ background: c }"
                :aria-label="`Skin tone ${c}`"
                :aria-pressed="state.skin === c"
                @click="setSkin(c)"
              />
              <input
                type="color"
                class="c2-color-input"
                :value="state.skin || '#c4846d'"
                aria-label="Custom skin tone"
                @change="setSkin(($event.target as HTMLInputElement).value)"
              />
            </div>

            <!-- Head Shape Morph System (works on EVERY head + conforms hair & accessories!) -->
            <details
              class="c2-details"
              :open="openCats.has('headShape')"
              @toggle="toggleCat('headShape', ($event.target as HTMLDetailsElement).open)"
            >
              <summary class="c2-summary">
                <span>HEAD SHAPE (MORPH)</span>
                <span class="c2-summary__val">{{ headShapeSummary }}</span>
              </summary>
              <div class="c2-details__body">
                <div class="c2-chips">
                  <button
                    v-for="preset in HEAD_PRESETS"
                    :key="preset.id"
                    type="button"
                    class="c2-chip"
                    :aria-pressed="!state.headMorph.shapeSrc && state.headMorph.preset === preset.id"
                    @click="applyHeadPreset(preset.id)"
                  >
                    {{ preset.label }}
                  </button>
                </div>

                <div class="c2-row">
                  <label class="c2-label" for="c2-head-shape-roster">ROSTER SHAPE</label>
                  <select
                    id="c2-head-shape-roster"
                    class="c2-select"
                    :value="state.headMorph.shapeSrc ?? ''"
                    @change="onHeadShapeRoster(($event.target as HTMLSelectElement).value)"
                  >
                    <option value="">None (sliders only)</option>
                    <optgroup v-for="year in YEARS" :key="year" :label="`SvR ${year} roster`">
                      <option v-for="r in rosterByYear(year)" :key="r.id" :value="r.id">{{ r.name }}</option>
                    </optgroup>
                  </select>
                </div>

                <div v-if="state.headMorph.shapeSrc" class="c2-row">
                  <label class="c2-label" for="c2-head-shape-amt">SHAPE BLEND</label>
                  <input
                    id="c2-head-shape-amt"
                    type="range"
                    class="c2-range"
                    min="0"
                    max="1"
                    step="0.02"
                    :value="state.headMorph.shapeAmount"
                    @input="onHeadMorphInput('shapeAmount', +($event.target as HTMLInputElement).value)"
                  />
                  <output class="c2-output">{{ Math.round(state.headMorph.shapeAmount * 100) }}%</output>
                </div>

                <div v-for="sl in HEAD_MORPH_SLIDERS" :key="sl.key" class="c2-row">
                  <label class="c2-label" :for="`c2-hm-${sl.key}`">{{ sl.label }}</label>
                  <input
                    :id="`c2-hm-${sl.key}`"
                    type="range"
                    class="c2-range"
                    min="-1"
                    max="1"
                    step="0.02"
                    :value="state.headMorph[sl.key]"
                    @input="onHeadMorphInput(sl.key, +($event.target as HTMLInputElement).value)"
                  />
                  <output class="c2-output">{{ Math.round(state.headMorph[sl.key] * 100) }}%</output>
                </div>

                <div class="c2-toolbar">
                  <button type="button" class="c2-bar-btn" @click="resetHeadMorph">RESET HEAD SHAPE</button>
                </div>
              </div>
            </details>

            <!-- Unified Hairstyles (2010 + 2009 + Roster Hair + Mascot Heads on ANY character!) -->
            <details
              class="c2-details"
              :open="openCats.has('hair')"
              @toggle="toggleCat('hair', ($event.target as HTMLDetailsElement).open)"
            >
              <summary class="c2-summary">
                <span>HAIRSTYLE</span>
                <span class="c2-summary__val">{{ hairSummary }}</span>
              </summary>
              <div class="c2-details__body">
                <div class="c2-color-row" role="group" aria-label="Hair colour">
                  <button
                    v-for="c in HAIR_COLOURS"
                    :key="c"
                    type="button"
                    class="c2-swatch"
                    :style="{ background: c }"
                    :aria-label="`Hair colour ${c}`"
                    :aria-pressed="state.hairColor === c"
                    @click="setHairColor(c)"
                  />
                  <input
                    type="color"
                    class="c2-color-input"
                    :value="state.hairColor"
                    aria-label="Custom hair colour"
                    @change="setHairColor(($event.target as HTMLInputElement).value)"
                  />
                </div>

                <div class="c2-chips">
                  <button
                    v-if="!isKit(state.head.src)"
                    type="button"
                    class="c2-chip"
                    :aria-pressed="!state.head.special && state.head.hair === 'orig'"
                    @click="setHair('orig')"
                  >
                    ORIG HAIR
                  </button>
                  <button
                    type="button"
                    class="c2-chip"
                    :aria-pressed="!state.head.special && !state.head.hair"
                    @click="setHair('')"
                  >
                    BALD
                  </button>
                  <button
                    type="button"
                    class="c2-chip"
                    :aria-pressed="hairTabSource === '10'"
                    @click="selectHairSource('10')"
                  >
                    2010 HAIR
                  </button>
                  <button
                    type="button"
                    class="c2-chip"
                    :aria-pressed="hairTabSource === '09'"
                    @click="selectHairSource('09')"
                  >
                    2009 HAIR
                  </button>
                  <button
                    type="button"
                    class="c2-chip"
                    :aria-pressed="hairTabSource === 'roster'"
                    @click="selectHairSource('roster')"
                  >
                    ROSTER HAIR
                  </button>
                  <button
                    type="button"
                    class="c2-chip"
                    :aria-pressed="hairTabSource === 'mascot'"
                    @click="selectHairSource('mascot')"
                  >
                    MASCOT
                  </button>
                </div>

                <div v-if="hairTabSource === '10'" class="c2-grid">
                  <button
                    v-for="(h, idx) in hairList10"
                    :key="h.id"
                    type="button"
                    class="c2-tile"
                    :title="`2010 Hair ${idx + 1}`"
                    :aria-pressed="!state.head.special && state.head.hair === `10:${h.id}`"
                    @click="setHair(`10:${h.id}`)"
                  >
                    <img v-if="hairThumb('10', h)" :src="hairThumb('10', h)!" alt="" loading="lazy" />
                    <span v-else>{{ idx + 1 }}</span>
                  </button>
                </div>

                <div v-else-if="hairTabSource === '09'" class="c2-grid">
                  <button
                    v-for="(h, idx) in hairList09"
                    :key="h.id"
                    type="button"
                    class="c2-tile"
                    :title="`2009 Hair ${idx + 1}`"
                    :aria-pressed="!state.head.special && state.head.hair === `09:${h.id}`"
                    @click="setHair(`09:${h.id}`)"
                  >
                    <img v-if="hairThumb('09', h)" :src="hairThumb('09', h)!" alt="" loading="lazy" />
                    <span v-else>{{ idx + 1 }}</span>
                  </button>
                </div>

                <template v-else-if="hairTabSource === 'roster'">
                  <div class="c2-toolbar">
                    <input
                      v-model="hairRosterQuery"
                      type="search"
                      class="c2-search"
                      placeholder="FIND ROSTER HAIR..."
                      aria-label="Find roster hair"
                      @focus="typing = true"
                      @blur="typing = false"
                    />
                  </div>
                  <div class="c2-grid c2-grid--big">
                    <button
                      v-for="r in filteredHairRoster"
                      :key="r.id"
                      type="button"
                      class="c2-tile c2-tile--roster"
                      :aria-pressed="!state.head.special && state.head.hair === `r:${r.id}`"
                      @click="setHair(`r:${r.id}`)"
                    >
                      <img v-if="thumbOf(r.id)" :src="thumbOf(r.id)!" alt="" loading="lazy" />
                      <span class="c2-tile__label">{{ r.name }}</span>
                    </button>
                  </div>
                </template>

                <div v-else class="c2-grid">
                  <button
                    type="button"
                    class="c2-tile"
                    :aria-pressed="!state.head.special"
                    @click="setSpecialHead('')"
                  >
                    NONE
                  </button>
                  <button
                    v-for="(sid, idx) in catalog.kits['10'].special"
                    :key="sid"
                    type="button"
                    class="c2-tile"
                    :title="SPECIAL_HEAD_LABELS[idx] ?? sid"
                    :aria-pressed="state.head.special === sid"
                    @click="setSpecialHead(sid)"
                  >
                    <img v-if="thumbOf(`10_${sid}`)" :src="thumbOf(`10_${sid}`)!" alt="" loading="lazy" />
                    <span v-else>{{ SPECIAL_HEAD_LABELS[idx] ?? sid }}</span>
                  </button>
                </div>
              </div>
            </details>

            <!-- Unified Face & Facial Features (switch between ALL 2010, 2009, AND 102 Roster Faces!) -->
            <h3 class="c2-heading">FACE &amp; FEATURES</h3>
            <div class="c2-chips">
              <button
                type="button"
                class="c2-chip"
                :aria-pressed="faceTabKit === '10'"
                @click="selectFaceTab('10')"
              >
                2010 FACES
              </button>
              <button
                type="button"
                class="c2-chip"
                :aria-pressed="faceTabKit === '09'"
                @click="selectFaceTab('09')"
              >
                2009 FACES
              </button>
              <button
                type="button"
                class="c2-chip"
                :aria-pressed="faceTabKit === 'roster'"
                @click="selectFaceTab('roster')"
              >
                ROSTER FACES
              </button>
            </div>

            <template v-if="faceTabKit === 'roster'">
              <div class="c2-toolbar">
                <input
                  v-model="faceRosterQuery"
                  type="search"
                  class="c2-search"
                  placeholder="FIND ANY ROSTER FACE..."
                  aria-label="Find roster face"
                  @focus="typing = true"
                  @blur="typing = false"
                />
              </div>
              <template v-for="year in YEARS" :key="year">
                <div v-if="filteredFaceRoster(year).length" class="c2-section">
                  <h4 class="c2-subheading">SVR {{ year }} FACES</h4>
                  <div class="c2-grid c2-grid--big">
                    <button
                      v-for="r in filteredFaceRoster(year)"
                      :key="r.id"
                      type="button"
                      class="c2-tile c2-tile--roster"
                      :aria-pressed="state.head.src === r.id"
                      @click="pickRosterFace(r.id)"
                    >
                      <img v-if="thumbOf(r.id)" :src="thumbOf(r.id)!" alt="" loading="lazy" />
                      <span class="c2-tile__label">{{ r.name }}</span>
                    </button>
                  </div>
                </div>
              </template>
            </template>

            <template v-else>
              <template v-for="cat in headCategoriesFor(faceTabKit)" :key="`${faceTabKit}-${cat.key}`">
                <details
                  class="c2-details"
                  :open="openCats.has(cat.key)"
                  @toggle="toggleCat(cat.key, ($event.target as HTMLDetailsElement).open)"
                >
                  <summary class="c2-summary">
                    <span>{{ cat.label }}</span>
                    <span class="c2-summary__val">
                      {{ state.head.src === faceTabKit ? categorySummary(faceTabKit, cat) : "Switch" }}
                    </span>
                  </summary>
                  <div class="c2-details__body">
                    <div
                      v-if="cat.dye === 'main' && state.head.src === faceTabKit && layerOfKey(cat.key)"
                      class="c2-color-row"
                      role="group"
                      :aria-label="`${cat.label} colour`"
                    >
                      <button
                        type="button"
                        class="c2-chip"
                        :aria-pressed="!layerOfKey(cat.key)?.color"
                        @click="setLayerColor(cat.key, null)"
                      >
                        ORIG
                      </button>
                      <button
                        v-for="c in SWATCH_COLOURS"
                        :key="c"
                        type="button"
                        class="c2-swatch"
                        :style="{ background: c }"
                        :aria-pressed="layerOfKey(cat.key)?.color === c"
                        @click="setLayerColor(cat.key, c)"
                      />
                      <input
                        type="color"
                        class="c2-color-input"
                        :value="layerOfKey(cat.key)?.color || '#888888'"
                        @change="setLayerColor(cat.key, ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                    <div class="c2-grid">
                      <button
                        v-if="!cat.required"
                        type="button"
                        class="c2-tile"
                        :aria-pressed="state.head.src === faceTabKit && !layerOfKey(cat.key)"
                        @click="setHeadKitLayer(faceTabKit, cat.key, '')"
                      >
                        NONE
                      </button>
                      <button
                        v-for="(opt, idx) in cat.options"
                        :key="opt.id"
                        type="button"
                        class="c2-tile"
                        :title="`${cat.label} ${idx + 1}`"
                        :aria-pressed="state.head.src === faceTabKit && isLayerSelected(cat, opt.id)"
                        @click="setHeadKitLayer(faceTabKit, cat.key, opt.id)"
                      >
                        <img
                          v-if="optionThumb(faceTabKit, opt)"
                          :src="optionThumb(faceTabKit, opt)!"
                          alt=""
                          loading="lazy"
                        />
                        <span v-else>{{ idx + 1 }}</span>
                      </button>
                    </div>
                  </div>
                </details>
              </template>
            </template>
          </template>

          <!-- ==================== BODY TAB ==================== -->
          <template v-else-if="tab === 'body' && catalog">
            <!-- Body Type Morph Presets (work on EVERY character & outfit!) -->
            <h3 class="c2-heading">BODY TYPE (MORPH)</h3>
            <div class="c2-chips">
              <button
                v-for="preset in BODY_PRESETS"
                :key="preset.id"
                type="button"
                class="c2-chip"
                :aria-pressed="!state.bodyMorph.shapeSrc && state.bodyMorph.preset === preset.id"
                @click="applyBodyPreset(preset.id)"
              >
                {{ preset.label }}
              </button>
            </div>

            <div class="c2-row">
              <label class="c2-label" for="c2-body-shape-roster">ROSTER BODY</label>
              <select
                id="c2-body-shape-roster"
                class="c2-select"
                :value="state.bodyMorph.shapeSrc ?? ''"
                @change="onBodyShapeRoster(($event.target as HTMLSelectElement).value)"
              >
                <option value="">None (morph sliders)</option>
                <optgroup v-for="year in YEARS" :key="year" :label="`SvR ${year} roster`">
                  <option v-for="r in rosterByYear(year)" :key="r.id" :value="r.id">{{ r.name }}</option>
                </optgroup>
              </select>
            </div>

            <div v-if="state.bodyMorph.shapeSrc" class="c2-row">
              <label class="c2-label" for="c2-body-shape-amt">SHAPE BLEND</label>
              <input
                id="c2-body-shape-amt"
                type="range"
                class="c2-range"
                min="0"
                max="1"
                step="0.02"
                :value="state.bodyMorph.shapeAmount"
                @input="onBodyMorphInput('shapeAmount', +($event.target as HTMLInputElement).value)"
              />
              <output class="c2-output">{{ Math.round(state.bodyMorph.shapeAmount * 100) }}%</output>
            </div>

            <template v-if="isKit(state.body.src)">
              <h3 class="c2-heading">BASE SKIN DETAIL</h3>
              <div class="c2-chips">
                <button
                  v-for="sz in bodySizes"
                  :key="sz"
                  type="button"
                  class="c2-chip"
                  :aria-pressed="state.body.size === sz"
                  @click="setBodySize(sz)"
                >
                  {{ SIZES[sz] }}
                </button>
              </div>
            </template>

            <h3 class="c2-heading">SKIN TONE</h3>
            <div class="c2-color-row" role="group" aria-label="Skin tone">
              <button type="button" class="c2-chip" :aria-pressed="!state.skin" @click="setSkin(null)">ORIG</button>
              <button
                v-for="c in SKIN_COLOURS"
                :key="c"
                type="button"
                class="c2-swatch"
                :style="{ background: c }"
                :aria-pressed="state.skin === c"
                @click="setSkin(c)"
              />
              <input
                type="color"
                class="c2-color-input"
                :value="state.skin || '#c4846d'"
                @change="setSkin(($event.target as HTMLInputElement).value)"
              />
            </div>

            <h3 class="c2-heading">BODY MORPH SLIDERS</h3>
            <div class="c2-row">
              <label class="c2-label" for="c2-height">HEIGHT</label>
              <input
                id="c2-height"
                type="range"
                class="c2-range"
                min="0.8"
                max="1.2"
                step="0.01"
                :value="state.height"
                @input="onProportionInput('height', +($event.target as HTMLInputElement).value)"
                @change="stage?.frame()"
              />
              <output class="c2-output">{{ Math.round(state.height * 100) }}%</output>
            </div>
            <div class="c2-row">
              <label class="c2-label" for="c2-bulk">WIDTH</label>
              <input
                id="c2-bulk"
                type="range"
                class="c2-range"
                min="0.8"
                max="1.2"
                step="0.01"
                :value="state.bulk"
                @input="onProportionInput('bulk', +($event.target as HTMLInputElement).value)"
                @change="stage?.frame()"
              />
              <output class="c2-output">{{ Math.round(state.bulk * 100) }}%</output>
            </div>

            <div v-for="sl in BODY_MORPH_SLIDERS" :key="sl.key" class="c2-row">
              <label class="c2-label" :for="`c2-bm-${sl.key}`">{{ sl.label }}</label>
              <input
                :id="`c2-bm-${sl.key}`"
                type="range"
                class="c2-range"
                :min="sl.min"
                :max="sl.max"
                step="0.02"
                :value="state.bodyMorph[sl.key]"
                @input="onBodyMorphInput(sl.key, +($event.target as HTMLInputElement).value)"
              />
              <output class="c2-output">{{ Math.round(state.bodyMorph[sl.key] * 100) }}%</output>
            </div>

            <div class="c2-toolbar">
              <button type="button" class="c2-bar-btn" @click="resetBodyMorph">RESET BODY MORPHS</button>
            </div>
          </template>

          <!-- ==================== OUTFIT TAB ==================== -->
          <template v-else-if="tab === 'outfit' && catalog">
            <div class="c2-chips">
              <button
                type="button"
                class="c2-chip"
                :aria-pressed="outfitTabSource === '10'"
                @click="selectOutfitTab('10')"
              >
                2010 CLOTHING
              </button>
              <button
                type="button"
                class="c2-chip"
                :aria-pressed="outfitTabSource === '09'"
                @click="selectOutfitTab('09')"
              >
                2009 CLOTHING
              </button>
              <button
                type="button"
                class="c2-chip"
                :aria-pressed="outfitTabSource === 'roster'"
                @click="selectOutfitTab('roster')"
              >
                ROSTER OUTFITS
              </button>
              <button
                type="button"
                class="c2-chip"
                :aria-pressed="outfitTabSource === 'mascot'"
                @click="selectOutfitTab('mascot')"
              >
                MASCOT SUITS
              </button>
            </div>

            <template v-if="outfitTabSource === 'roster'">
              <div class="c2-toolbar">
                <input
                  v-model="outfitRosterQuery"
                  type="search"
                  class="c2-search"
                  placeholder="FIND ANY ROSTER OUTFIT..."
                  aria-label="Find roster outfit"
                  @focus="typing = true"
                  @blur="typing = false"
                />
              </div>
              <template v-for="year in YEARS" :key="year">
                <div v-if="filteredOutfitRoster(year).length" class="c2-section">
                  <h4 class="c2-subheading">SVR {{ year }} OUTFITS</h4>
                  <div class="c2-grid c2-grid--big">
                    <button
                      v-for="r in filteredOutfitRoster(year)"
                      :key="r.id"
                      type="button"
                      class="c2-tile c2-tile--roster"
                      :aria-pressed="state.body.src === r.id"
                      @click="pickRosterOutfit(r.id)"
                    >
                      <img v-if="thumbOf(r.id)" :src="thumbOf(r.id)!" alt="" loading="lazy" />
                      <span class="c2-tile__label">{{ r.name }}</span>
                    </button>
                  </div>
                </div>
              </template>
            </template>

            <template v-else-if="outfitTabSource === 'mascot'">
              <h3 class="c2-heading">MASCOT SUITS</h3>
              <div class="c2-chips">
                <button
                  v-for="m in MASCOT_SUIT_LIST"
                  :key="m.id"
                  type="button"
                  class="c2-chip"
                  :aria-pressed="state.body.src === m.id"
                  @click="pickMascotSuit(m.id)"
                >
                  {{ m.label }}
                </button>
              </div>
            </template>

            <template v-else>
              <!-- Jacket -->
              <h3 class="c2-heading">JACKET</h3>
              <div class="c2-chips">
                <button
                  type="button"
                  class="c2-chip"
                  :aria-pressed="state.body.src === outfitTabSource && !state.body.jacket"
                  @click="setKitMeshVariant(outfitTabSource, 'jacket', '')"
                >
                  NONE
                </button>
                <button
                  v-for="(jk, idx) in jacketKeysFor(outfitTabSource)"
                  :key="jk"
                  type="button"
                  class="c2-chip"
                  :aria-pressed="state.body.src === outfitTabSource && state.body.jacket === jk"
                  @click="setKitMeshVariant(outfitTabSource, 'jacket', jk)"
                >
                  {{ JACKET_NAMES[idx] ?? jk }}
                </button>
              </div>
              <template v-if="state.body.src === outfitTabSource && state.body.jacket">
                <div class="c2-color-row" role="group" aria-label="Jacket colour">
                  <button type="button" class="c2-chip" :aria-pressed="!state.body.jcolor" @click="setMeshColor('jcolor', null)">
                    ORIG
                  </button>
                  <button
                    v-for="c in SWATCH_COLOURS"
                    :key="c"
                    type="button"
                    class="c2-swatch"
                    :style="{ background: c }"
                    :aria-pressed="state.body.jcolor === c"
                    @click="setMeshColor('jcolor', c)"
                  />
                  <input
                    type="color"
                    class="c2-color-input"
                    :value="state.body.jcolor || '#888888'"
                    @change="setMeshColor('jcolor', ($event.target as HTMLInputElement).value)"
                  />
                </div>
                <div class="c2-grid">
                  <button
                    v-for="(tex, idx) in catalog.kits[outfitTabSource].jackets[state.body.jacket] ?? []"
                    :key="tex"
                    type="button"
                    class="c2-tile"
                    :title="`Jacket ${idx + 1}`"
                    :aria-pressed="state.body.jtex === tex"
                    @click="setMeshTex('jtex', tex)"
                  >
                    <img
                      v-if="variantThumb(outfitTabSource, 'j', state.body.jacket, tex)"
                      :src="variantThumb(outfitTabSource, 'j', state.body.jacket, tex)!"
                      alt=""
                      loading="lazy"
                    />
                    <span v-else>{{ idx + 1 }}</span>
                  </button>
                </div>
              </template>

              <!-- Pants -->
              <h3 class="c2-heading">PANTS</h3>
              <div class="c2-chips">
                <button
                  type="button"
                  class="c2-chip"
                  :aria-pressed="state.body.src === outfitTabSource && !state.body.pants"
                  @click="setKitMeshVariant(outfitTabSource, 'pants', '')"
                >
                  NONE
                </button>
                <button
                  v-for="(pk, idx) in pantsKeysFor(outfitTabSource)"
                  :key="pk"
                  type="button"
                  class="c2-chip"
                  :aria-pressed="state.body.src === outfitTabSource && state.body.pants === pk"
                  @click="setKitMeshVariant(outfitTabSource, 'pants', pk)"
                >
                  {{ PANTS_NAMES[idx] ?? pk }}
                </button>
              </div>
              <template v-if="state.body.src === outfitTabSource && state.body.pants">
                <div class="c2-color-row" role="group" aria-label="Pants colour">
                  <button type="button" class="c2-chip" :aria-pressed="!state.body.pcolor" @click="setMeshColor('pcolor', null)">
                    ORIG
                  </button>
                  <button
                    v-for="c in SWATCH_COLOURS"
                    :key="c"
                    type="button"
                    class="c2-swatch"
                    :style="{ background: c }"
                    :aria-pressed="state.body.pcolor === c"
                    @click="setMeshColor('pcolor', c)"
                  />
                  <input
                    type="color"
                    class="c2-color-input"
                    :value="state.body.pcolor || '#888888'"
                    @change="setMeshColor('pcolor', ($event.target as HTMLInputElement).value)"
                  />
                </div>
                <div class="c2-grid">
                  <button
                    v-for="(tex, idx) in catalog.kits[outfitTabSource].pants[state.body.pants] ?? []"
                    :key="tex"
                    type="button"
                    class="c2-tile"
                    :title="`Pants ${idx + 1}`"
                    :aria-pressed="state.body.ptex === tex"
                    @click="setMeshTex('ptex', tex)"
                  >
                    <img
                      v-if="variantThumb(outfitTabSource, 'p', state.body.pants, tex)"
                      :src="variantThumb(outfitTabSource, 'p', state.body.pants, tex)!"
                      alt=""
                      loading="lazy"
                    />
                    <span v-else>{{ idx + 1 }}</span>
                  </button>
                </div>
              </template>

              <!-- Ring attire categories -->
              <h3 class="c2-heading">RING ATTIRE</h3>
              <template v-for="cat in outfitCategoriesFor(outfitTabSource)" :key="`${outfitTabSource}-${cat.key}`">
                <details
                  class="c2-details"
                  :open="openCats.has(cat.key)"
                  @toggle="toggleCat(cat.key, ($event.target as HTMLDetailsElement).open)"
                >
                  <summary class="c2-summary">
                    <span>{{ cat.label }}</span>
                    <span class="c2-summary__val">
                      {{ state.body.src === outfitTabSource ? categorySummary(outfitTabSource, cat) : "Switch" }}
                    </span>
                  </summary>
                  <div class="c2-details__body">
                    <div v-if="cat.key === 'top'" class="c2-chips">
                      <button
                        v-for="cut in topCuts(outfitTabSource, cat)"
                        :key="cut"
                        type="button"
                        class="c2-chip"
                        :aria-pressed="activeTopCut(outfitTabSource, cat) === cut"
                        @click="selectTopCut(outfitTabSource, cat, cut)"
                      >
                        {{ CUTS[outfitTabSource][cut] ?? cut }}
                      </button>
                    </div>
                    <div
                      v-if="cat.dye === 'main' && state.body.src === outfitTabSource && layerOfKey(cat.key)"
                      class="c2-color-row"
                      role="group"
                      :aria-label="`${cat.label} colour`"
                    >
                      <button
                        type="button"
                        class="c2-chip"
                        :aria-pressed="!layerOfKey(cat.key)?.color"
                        @click="setLayerColor(cat.key, null)"
                      >
                        ORIG
                      </button>
                      <button
                        v-for="c in SWATCH_COLOURS"
                        :key="c"
                        type="button"
                        class="c2-swatch"
                        :style="{ background: c }"
                        :aria-pressed="layerOfKey(cat.key)?.color === c"
                        @click="setLayerColor(cat.key, c)"
                      />
                      <input
                        type="color"
                        class="c2-color-input"
                        :value="layerOfKey(cat.key)?.color || '#888888'"
                        @change="setLayerColor(cat.key, ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                    <div class="c2-grid">
                      <button
                        v-if="!cat.required"
                        type="button"
                        class="c2-tile"
                        :aria-pressed="state.body.src === outfitTabSource && !layerOfKey(cat.key)"
                        @click="setBodyKitLayer(outfitTabSource, cat.key, '')"
                      >
                        NONE
                      </button>
                      <button
                        v-for="(opt, idx) in filteredCategoryOptions(outfitTabSource, cat)"
                        :key="opt.id"
                        type="button"
                        class="c2-tile"
                        :title="`${cat.label} ${idx + 1}`"
                        :aria-pressed="state.body.src === outfitTabSource && isLayerSelected(cat, opt.id)"
                        @click="setBodyKitLayer(outfitTabSource, cat.key, opt.id)"
                      >
                        <img
                          v-if="optionThumb(outfitTabSource, opt)"
                          :src="optionThumb(outfitTabSource, opt)!"
                          alt=""
                          loading="lazy"
                        />
                        <span v-else>{{ idx + 1 }}</span>
                      </button>
                    </div>
                  </div>
                </details>
              </template>
            </template>
          </template>

          <!-- ==================== GEAR TAB ==================== -->
          <template v-else-if="tab === 'gear' && catalog">
            <div class="c2-chips">
              <button type="button" class="c2-chip" :aria-pressed="gearTabKit === '10'" @click="selectGearKit('10')">
                2010 GEAR
              </button>
              <button type="button" class="c2-chip" :aria-pressed="gearTabKit === '09'" @click="selectGearKit('09')">
                2009 GEAR
              </button>
            </div>
            <h3 class="c2-heading">GEAR</h3>
            <template v-for="cat in gearCategoriesFor(gearTabKit)" :key="`${gearTabKit}-${cat.key}`">
              <details
                class="c2-details"
                :open="openCats.has(cat.key)"
                @toggle="toggleCat(cat.key, ($event.target as HTMLDetailsElement).open)"
              >
                <summary class="c2-summary">
                  <span>{{ cat.label }}</span>
                  <span class="c2-summary__val">
                    {{ state.body.src === gearTabKit ? categorySummary(gearTabKit, cat) : "Switch" }}
                  </span>
                </summary>
                <div class="c2-details__body">
                  <div
                    v-if="cat.dye === 'main' && state.body.src === gearTabKit && layerOfKey(cat.key)"
                    class="c2-color-row"
                    role="group"
                    :aria-label="`${cat.label} colour`"
                  >
                    <button
                      type="button"
                      class="c2-chip"
                      :aria-pressed="!layerOfKey(cat.key)?.color"
                      @click="setLayerColor(cat.key, null)"
                    >
                      ORIG
                    </button>
                    <button
                      v-for="c in SWATCH_COLOURS"
                      :key="c"
                      type="button"
                      class="c2-swatch"
                      :style="{ background: c }"
                      :aria-pressed="layerOfKey(cat.key)?.color === c"
                      @click="setLayerColor(cat.key, c)"
                    />
                    <input
                      type="color"
                      class="c2-color-input"
                      :value="layerOfKey(cat.key)?.color || '#888888'"
                      @change="setLayerColor(cat.key, ($event.target as HTMLInputElement).value)"
                    />
                  </div>
                  <div class="c2-grid">
                    <button
                      type="button"
                      class="c2-tile"
                      :aria-pressed="state.body.src === gearTabKit && !layerOfKey(cat.key)"
                      @click="setBodyKitLayer(gearTabKit, cat.key, '')"
                    >
                      NONE
                    </button>
                    <button
                      v-for="(opt, idx) in cat.options"
                      :key="opt.id"
                      type="button"
                      class="c2-tile"
                      :title="`${cat.label} ${idx + 1}`"
                      :aria-pressed="state.body.src === gearTabKit && isLayerSelected(cat, opt.id)"
                      @click="setBodyKitLayer(gearTabKit, cat.key, opt.id)"
                    >
                      <img
                        v-if="optionThumb(gearTabKit, opt)"
                        :src="optionThumb(gearTabKit, opt)!"
                        alt=""
                        loading="lazy"
                      />
                      <span v-else>{{ idx + 1 }}</span>
                    </button>
                  </div>
                </div>
              </details>
            </template>
          </template>

          <!-- ==================== INK TAB ==================== -->
          <template v-else-if="tab === 'ink' && catalog">
            <div class="c2-chips">
              <button type="button" class="c2-chip" :aria-pressed="inkTabKit === '10'" @click="selectInkKit('10')">
                2010 INK
              </button>
              <button type="button" class="c2-chip" :aria-pressed="inkTabKit === '09'" @click="selectInkKit('09')">
                2009 INK
              </button>
            </div>
            <h3 class="c2-heading">TATTOOS &amp; LOGOS</h3>
            <div class="c2-chips">
              <button type="button" class="c2-chip" :aria-pressed="!state.inkOver" @click="setInkOver(false)">
                ON SKIN
              </button>
              <button type="button" class="c2-chip" :aria-pressed="state.inkOver" @click="setInkOver(true)">
                OVER CLOTHES
              </button>
            </div>
            <template v-for="cat in inkCategoriesFor(inkTabKit)" :key="`${inkTabKit}-${cat.key}`">
              <details
                class="c2-details"
                :open="openCats.has(cat.key)"
                @toggle="toggleCat(cat.key, ($event.target as HTMLDetailsElement).open)"
              >
                <summary class="c2-summary">
                  <span>{{ cat.label }}</span>
                  <span class="c2-summary__val">
                    {{ state.body.src === inkTabKit ? categorySummary(inkTabKit, cat) : "Switch" }}
                  </span>
                </summary>
                <div class="c2-details__body">
                  <div
                    v-if="cat.dye === 'main' && state.body.src === inkTabKit && layerOfKey(cat.key)"
                    class="c2-color-row"
                    role="group"
                    :aria-label="`${cat.label} colour`"
                  >
                    <button
                      type="button"
                      class="c2-chip"
                      :aria-pressed="!layerOfKey(cat.key)?.color"
                      @click="setLayerColor(cat.key, null)"
                    >
                      ORIG
                    </button>
                    <button
                      v-for="c in SWATCH_COLOURS"
                      :key="c"
                      type="button"
                      class="c2-swatch"
                      :style="{ background: c }"
                      :aria-pressed="layerOfKey(cat.key)?.color === c"
                      @click="setLayerColor(cat.key, c)"
                    />
                    <input
                      type="color"
                      class="c2-color-input"
                      :value="layerOfKey(cat.key)?.color || '#888888'"
                      @change="setLayerColor(cat.key, ($event.target as HTMLInputElement).value)"
                    />
                  </div>
                  <div class="c2-grid">
                    <button
                      type="button"
                      class="c2-tile"
                      :aria-pressed="state.body.src === inkTabKit && !layerOfKey(cat.key)"
                      @click="setBodyKitLayer(inkTabKit, cat.key, '')"
                    >
                      NONE
                    </button>
                    <button
                      v-for="(opt, idx) in cat.options"
                      :key="opt.id"
                      type="button"
                      class="c2-tile"
                      :title="`${cat.label} ${idx + 1}`"
                      :aria-pressed="state.body.src === inkTabKit && isLayerSelected(cat, opt.id)"
                      @click="setBodyKitLayer(inkTabKit, cat.key, opt.id)"
                    >
                      <img
                        v-if="optionThumb(inkTabKit, opt)"
                        :src="optionThumb(inkTabKit, opt)!"
                        alt=""
                        loading="lazy"
                      />
                      <span v-else>{{ idx + 1 }}</span>
                    </button>
                  </div>
                </div>
              </details>
            </template>
          </template>

          <!-- ==================== EXTRAS TAB ==================== -->
          <template v-else-if="tab === 'extras' && catalog">
            <p class="c2-hint">HATS, MASKS, GLASSES AND MORE. WEAR AS MANY AS YOU LIKE, ON ANY HEAD.</p>

            <div v-for="(acc, idx) in state.acc" :key="`${acc.kit}-${acc.id}`" class="c2-acc-active">
              <div class="c2-saved-row">
                <img v-if="thumbOf(`${acc.kit}_${acc.id}`)" :src="thumbOf(`${acc.kit}_${acc.id}`)!" class="c2-acc-thumb" alt="" />
                <span class="c2-acc-name">20{{ acc.kit }} &middot; {{ acc.id.toUpperCase() }}</span>
                <button type="button" class="c2-bar-btn c2-bar-btn--danger" @click="removeAccessory(idx)">REMOVE</button>
              </div>
              <div class="c2-color-row" role="group" aria-label="Accessory colour">
                <button type="button" class="c2-chip" :aria-pressed="!acc.color" @click="setAccessoryColor(idx, null)">
                  ORIG
                </button>
                <button
                  v-for="c in SWATCH_COLOURS"
                  :key="c"
                  type="button"
                  class="c2-swatch"
                  :style="{ background: c }"
                  :aria-pressed="acc.color === c"
                  @click="setAccessoryColor(idx, c)"
                />
                <input
                  type="color"
                  class="c2-color-input"
                  :value="acc.color || '#888888'"
                  @change="setAccessoryColor(idx, ($event.target as HTMLInputElement).value)"
                />
              </div>
            </div>

            <template v-for="kitId in (['10', '09'] as const)" :key="kitId">
              <h3 class="c2-heading">20{{ kitId }} ACCESSORIES</h3>
              <div class="c2-grid">
                <button
                  v-for="(aid, idx) in catalog.kits[kitId].acc"
                  :key="aid"
                  type="button"
                  class="c2-tile"
                  :title="`Accessory ${idx + 1}`"
                  :aria-pressed="hasAccessory(kitId, aid)"
                  @click="toggleAccessory(kitId, aid)"
                >
                  <img v-if="thumbOf(`${kitId}_${aid}`)" :src="thumbOf(`${kitId}_${aid}`)!" alt="" loading="lazy" />
                  <span v-else>{{ idx + 1 }}</span>
                </button>
              </div>
            </template>
          </template>
        </div>

        <!-- Footer Action Strip -->
        <footer class="c2-footer">
          <button type="button" class="c2-bar-btn" @click="onRandomize">RANDOM</button>
          <button type="button" class="c2-bar-btn" @click="onSave">SAVE</button>
          <button type="button" class="c2-bar-btn" @click="onCapture">PICTURE</button>
          <button
            type="button"
            class="c2-bar-btn c2-bar-btn--export"
            :disabled="exporting"
            @click="onExportGlb"
          >
            {{ exporting ? "EXPORTING…" : "EXPORT GLB" }}
          </button>
        </footer>
      </section>

      <!-- Bottom N64 Controller Hint Bar -->
      <ConfigControllerBar :hints="controllerHints" />
    </template>
  </ConfigScreenShell>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue";
import { playMenuCue } from "@/audio/menuAudio";
import { Creator2DataStore } from "@/content/creator2Data";
import {
  BODY_PRESETS,
  HEAD_PRESETS,
  bodyMorphFromPreset,
  defaultBodyMorph,
  defaultHeadMorph,
  headMorphFromPreset,
  type Creator2BodyMorph,
  type Creator2HeadMorph,
} from "@/content/creator2Morph";
import {
  CUTS,
  HAIR_COLOURS,
  JACKET_NAMES,
  MASCOT_HEAD_FOR,
  PANTS_NAMES,
  SIZES,
  SKIN_COLOURS,
  SPECIAL_HEAD_LABELS,
  SWATCH_COLOURS,
  TABS,
  VIEWS,
  YEARS,
  customBody,
  customHead,
  isKit,
  isMascot,
  layerMapOf,
  newState,
  parseHairSpec,
  randomizeState,
  rosterById,
  slugifyName,
  validateState,
  type Creator2BodySize,
  type Creator2CamMode,
  type Creator2Catalog,
  type Creator2Category,
  type Creator2HairEntry,
  type Creator2KitId,
  type Creator2MascotId,
  type Creator2Option,
  type Creator2State,
  type Creator2TabId,
  type Creator2ViewId,
} from "@/content/creator2Types";
import { pollGamepadBindings, virtualInputFor, virtualInputForBinding } from "@/input/VirtualController";
import { Creator2Stage, type Creator2StageStats } from "@/render/character/Creator2Stage";
import {
  ConfigBreadcrumbHeader,
  ConfigControllerBar,
  ConfigMenuBar,
  ConfigPreviewBooth,
  ConfigScreenShell,
} from "@/ui/configuration-menus";
import type { ControllerHintItem } from "@/ui/controllerIcons";

const emit = defineEmits<{ back: [] }>();

const HEAD_CAT_KEYS = ["face", "eye", "brow", "lip", "beard", "paint", "mask"] as const;
const OUTFIT_CAT_KEYS = ["trunks", "top", "sleeves", "legs"] as const;
const GEAR_CAT_KEYS = ["elbow", "wrist", "glove", "belt", "knee", "boot", "strap"] as const;
const INK_CAT_KEYS = ["tatfront", "tatback", "tatarm", "tatleg", "tattrunk"] as const;

const MASCOT_SUIT_LIST: ReadonlyArray<{ id: Creator2MascotId; label: string }> = [
  { id: "mk1", label: "Bear" },
  { id: "mk2", label: "Panda" },
  { id: "mk3", label: "Tiger" },
];

type NumericBodyMorphKey = Exclude<keyof Creator2BodyMorph, "preset" | "shapeSrc">;
type NumericHeadMorphKey = Exclude<keyof Creator2HeadMorph, "preset" | "shapeSrc">;

const BODY_MORPH_SLIDERS: ReadonlyArray<{ key: NumericBodyMorphKey; label: string; min: number; max: number }> = [
  { key: "shoulders", label: "SHOULDERS", min: -1, max: 1 },
  { key: "chest", label: "CHEST / BUST", min: -1, max: 1 },
  { key: "abdomen", label: "ABDOMEN", min: -1, max: 1 },
  { key: "waist", label: "WAIST", min: -1, max: 1 },
  { key: "hips", label: "HIPS / GLUTES", min: -1, max: 1 },
  { key: "arms", label: "ARMS", min: -1, max: 1 },
  { key: "legs", label: "LEGS", min: -1, max: 1 },
  { key: "neck", label: "NECK", min: -1, max: 1 },
  { key: "feminine", label: "FEMININE", min: 0, max: 1 },
];

const HEAD_MORPH_SLIDERS: ReadonlyArray<{ key: NumericHeadMorphKey; label: string }> = [
  { key: "size", label: "HEAD SIZE" },
  { key: "width", label: "HEAD WIDTH" },
  { key: "length", label: "HEAD LENGTH" },
  { key: "jaw", label: "JAW WIDTH" },
  { key: "chin", label: "CHIN" },
  { key: "cheeks", label: "CHEEKBONES" },
  { key: "brow", label: "BROW" },
  { key: "nose", label: "NOSE" },
  { key: "cranium", label: "CRANIUM" },
];

const store = {
  get<T>(k: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(`wc.${k}`);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(k: string, v: unknown): boolean {
    try {
      localStorage.setItem(`wc.${k}`, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  },
};

const stageCanvas = ref<HTMLCanvasElement | null>(null);
const panelBody = ref<HTMLElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);

const dataStore = new Creator2DataStore();
const stage = shallowRef<Creator2Stage | null>(null);
const catalog = shallowRef<Creator2Catalog | null>(null);
const kitLoadedTick = ref(0);

const state = reactive<Creator2State>(newState());
const savedList = ref<Creator2State[]>(store.get<Creator2State[]>("mine", []));
const tab = ref<Creator2TabId>("roster");
const camMode = ref<Creator2CamMode>("body");
const view = ref<Creator2ViewId>("tex");
const rosterQuery = ref("");
const faceRosterQuery = ref("");
const hairRosterQuery = ref("");
const outfitRosterQuery = ref("");
const faceTabKit = ref<"10" | "09" | "roster">("10");
const hairTabSource = ref<"10" | "09" | "roster" | "mascot">("10");
const outfitTabSource = ref<"10" | "09" | "roster" | "mascot">("10");
const gearTabKit = ref<Creator2KitId>("10");
const inkTabKit = ref<Creator2KitId>("10");
const openCats = reactive(new Set<string>(["face", "hair", "top", "trunks", "elbow", "tatfront"]));
const topCutByKit = reactive<Partial<Record<Creator2KitId, string>>>({});

const stageReady = ref(false);
const loadingParts = ref(false);
const loadingLabel = ref("LOADING CREATOR 2…");
const bootError = ref("");
const exporting = ref(false);
const typing = ref(false);
const stats = ref<Creator2StageStats | null>(null);
const toastMessage = ref("");
const toastError = ref(false);
let toastTimer: number | null = null;
let lastBuild: Promise<void> = Promise.resolve();
let stopGamepad: (() => void) | null = null;

const controllerHints: readonly ControllerHintItem[] = [
  { icons: ["stick"], label: "ORBIT / ZOOM" },
  { icons: ["l", "r"], label: "SWITCH TAB" },
  { icons: ["b"], label: "BACK TO MENU" },
];

const activeTabLabel = computed(() => TABS.find((t) => t.id === tab.value)?.label.toUpperCase() ?? "ROSTER");

const bodyKitId = computed<Creator2KitId | null>(() => (isKit(state.body.src) ? state.body.src : null));
const bodyKit = computed(() => (bodyKitId.value && catalog.value ? catalog.value.kits[bodyKitId.value] : null));

const hairList10 = computed(() => (catalog.value ? catalog.value.kits["10"].hair.filter((h) => h.id) : []));
const hairList09 = computed(() =>
  catalog.value
    ? catalog.value.kits["09"].hair.filter((h) => h.id && catalog.value!.kits["09"].hairMesh.includes(h.id))
    : [],
);

const bodySizes = computed<Creator2BodySize[]>(() => {
  if (!bodyKit.value) return [];
  const order = "smlx";
  return (Object.keys(bodyKit.value.skin) as Creator2BodySize[]).sort(
    (a, b) => order.indexOf(a[1]) - order.indexOf(b[1]),
  );
});

function jacketKeysFor(kit: Creator2KitId): string[] {
  if (!catalog.value) return [];
  const j = catalog.value.kits[kit].jackets;
  return Object.keys(j).filter((k) => j[k].length > 0);
}

function pantsKeysFor(kit: Creator2KitId): string[] {
  if (!catalog.value) return [];
  const p = catalog.value.kits[kit].pants;
  return Object.keys(p).filter((k) => p[k].length > 0);
}

function pickCategories(kit: Creator2KitId | null, keys: readonly string[]): Creator2Category[] {
  if (!kit || !catalog.value) return [];
  const all = catalog.value.kits[kit].cats;
  return keys
    .map((k) => all.find((c) => c.key === k))
    .filter((c): c is Creator2Category => Boolean(c && c.options.length > 0));
}

function headCategoriesFor(kit: Creator2KitId): Creator2Category[] {
  return pickCategories(kit, HEAD_CAT_KEYS);
}
function outfitCategoriesFor(kit: Creator2KitId): Creator2Category[] {
  return pickCategories(kit, OUTFIT_CAT_KEYS);
}
function gearCategoriesFor(kit: Creator2KitId): Creator2Category[] {
  return pickCategories(kit, GEAR_CAT_KEYS);
}
function inkCategoriesFor(kit: Creator2KitId): Creator2Category[] {
  return pickCategories(kit, INK_CAT_KEYS);
}

const headShapeSummary = computed(() => {
  if (state.headMorph.shapeSrc && catalog.value) {
    const r = rosterById(catalog.value, state.headMorph.shapeSrc);
    return r ? `${r.name} (${Math.round(state.headMorph.shapeAmount * 100)}%)` : "Roster";
  }
  return HEAD_PRESETS.find((p) => p.id === state.headMorph.preset)?.label ?? "Custom";
});

const hairSummary = computed(() => {
  if (state.head.special) return "Mascot";
  const parsed = parseHairSpec(state.head.hair, state.head.src);
  if (parsed.kind === "bald") return "Bald";
  if (parsed.kind === "orig") return "Original";
  if (parsed.kind === "roster") {
    return (catalog.value && rosterById(catalog.value, parsed.rosterId)?.name) || parsed.rosterId;
  }
  return `20${parsed.kit} · ${parsed.id.toUpperCase()}`;
});

function filteredFaceRoster(year: number) {
  const q = faceRosterQuery.value.trim().toLowerCase();
  return rosterByYear(year).filter((r) => !q || r.name.toLowerCase().includes(q));
}

function filteredOutfitRoster(year: number) {
  const q = outfitRosterQuery.value.trim().toLowerCase();
  return rosterByYear(year).filter((r) => !q || r.name.toLowerCase().includes(q));
}

const filteredHairRoster = computed(() => {
  if (!catalog.value) return [];
  const q = hairRosterQuery.value.trim().toLowerCase();
  return catalog.value.roster.filter((r) => !q || r.name.toLowerCase().includes(q));
});

const billingText = computed(() => {
  if (!catalog.value) return "";
  const labelOf = (s: string) => {
    if (isKit(s)) return `Custom (20${s} parts)`;
    if (isMascot(s)) return "Mascot suit";
    const r = rosterById(catalog.value!, s);
    return r ? `${r.name}, SvR ${r.year}` : s;
  };
  const b = labelOf(state.body.src);
  const h = labelOf(state.head.src);
  return b === h ? b : `Head: ${h} · Body: ${b}`;
});

function rosterByYear(year: number) {
  return catalog.value ? catalog.value.roster.filter((r) => r.year === year) : [];
}

function filteredRoster(year: number) {
  const q = rosterQuery.value.trim().toLowerCase();
  return rosterByYear(year).filter((r) => !q || r.name.toLowerCase().includes(q));
}

const totalFilteredRoster = computed(() => YEARS.reduce((n, y) => n + filteredRoster(y).length, 0));

function thumbOf(id: string): string | null {
  void kitLoadedTick.value;
  return dataStore.thumbDataUrl(id);
}

function hairThumb(kit: Creator2KitId, h: Creator2HairEntry): string | null {
  void kitLoadedTick.value;
  return dataStore.thumbDataUrl(`${kit}_${h.id}`) ?? dataStore.textureDataUrl(kit, h.face);
}

function optionThumb(kit: Creator2KitId, opt: Creator2Option): string | null {
  void kitLoadedTick.value;
  return dataStore.textureDataUrl(kit, Object.values(opt.tex)[0]);
}

function variantThumb(kit: Creator2KitId, prefix: "j" | "p", variant: string, tex: string): string | null {
  void kitLoadedTick.value;
  const suffix = prefix === "j" ? (kit === "10" ? "body1" : "body") : kit === "10" ? "pants1" : "pants";
  return dataStore.textureDataUrl(kit, `${prefix}${variant}_${tex}_${suffix}`);
}

function flash(msg: string, isError = false): void {
  toastMessage.value = msg;
  toastError.value = isError;
  if (toastTimer != null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastMessage.value = "";
  }, 3500);
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function snapshotState(): Creator2State {
  return clonePlain({
    name: state.name,
    body: state.body,
    head: state.head,
    skin: state.skin,
    hairColor: state.hairColor,
    inkOver: state.inkOver,
    acc: state.acc,
    height: state.height,
    bulk: state.bulk,
    bodyMorph: state.bodyMorph,
    headMorph: state.headMorph,
  });
}

function applyStateObject(next: Creator2State): void {
  state.name = next.name;
  state.body = { ...next.body, layers: { ...next.body.layers } };
  state.head = { ...next.head, layers: { ...next.head.layers } };
  state.skin = next.skin;
  state.hairColor = next.hairColor;
  state.inkOver = next.inkOver;
  state.acc = next.acc.map((a) => ({ ...a }));
  state.height = next.height;
  state.bulk = next.bulk;
  state.bodyMorph = { ...defaultBodyMorph(), ...(next.bodyMorph ?? {}) };
  state.headMorph = { ...defaultHeadMorph(), ...(next.headMorph ?? {}) };
  syncSubTabViews();
}

function syncSubTabViews(): void {
  faceTabKit.value = isKit(state.head.src) ? state.head.src : "roster";
  outfitTabSource.value = isKit(state.body.src) ? state.body.src : isMascot(state.body.src) ? "mascot" : "roster";
  if (isKit(state.body.src)) {
    gearTabKit.value = state.body.src;
    inkTabKit.value = state.body.src;
  }
}

function persistCurrent(): void {
  store.set("current", snapshotState());
}

async function ensureKitLoaded(kit: Creator2KitId): Promise<void> {
  if (!dataStore.tex[kit]) {
    await dataStore.loadKit(kit);
    kitLoadedTick.value += 1;
  }
}

async function ensureVisibleKitLoaded(): Promise<void> {
  const needed = new Set<Creator2KitId>();
  if (isKit(state.head.src)) needed.add(state.head.src);
  if (isKit(state.body.src)) needed.add(state.body.src);
  if (tab.value === "head") {
    if (faceTabKit.value === "10" || faceTabKit.value === "09") needed.add(faceTabKit.value);
    if (hairTabSource.value === "10" || hairTabSource.value === "09") needed.add(hairTabSource.value);
  } else if (tab.value === "outfit") {
    if (outfitTabSource.value === "10" || outfitTabSource.value === "09") needed.add(outfitTabSource.value);
  } else if (tab.value === "gear") {
    needed.add(gearTabKit.value);
  } else if (tab.value === "ink") {
    needed.add(inkTabKit.value);
  }
  await Promise.all([...needed].map((k) => ensureKitLoaded(k)));
}

function rebuild(reframe = false): Promise<void> {
  persistCurrent();
  const job = (async () => {
    if (!stage.value) return;
    loadingParts.value = true;
    loadingLabel.value = "LOADING PARTS…";
    try {
      await ensureVisibleKitLoaded();
      const applied = await stage.value.build(snapshotState());
      if (applied) {
        stats.value = stage.value.getStats();
        kitLoadedTick.value += 1;
        if (reframe) stage.value.frame();
      }
    } catch (err) {
      console.error(err);
      flash(err instanceof Error ? err.message : "Could not load part", true);
    } finally {
      loadingParts.value = false;
    }
  })();
  lastBuild = job;
  return job;
}

function selectTab(next: Creator2TabId): void {
  if (tab.value === next) return;
  tab.value = next;
  playMenuCue("move");
  if (panelBody.value) panelBody.value.scrollTop = 0;
  void ensureVisibleKitLoaded();
}

function setCamMode(next: Creator2CamMode): void {
  camMode.value = next;
  if (stage.value) {
    stage.value.camMode = next;
    stage.value.frame();
  }
  playMenuCue("toggle");
}

function setView(next: Creator2ViewId): void {
  view.value = next;
  if (stage.value) {
    stage.value.view = next;
    stage.value.applyView();
  }
  playMenuCue("toggle");
}

function pickRoster(id: string): void {
  if (!catalog.value) return;
  const entry = rosterById(catalog.value, id);
  if (!entry) return;
  applyStateObject({
    ...newState(),
    name: entry.name,
    body: { src: id, layers: {} },
    head: { src: id, hair: "orig", special: "", layers: {} },
  });
  playMenuCue("select");
  void rebuild(true);
}

function startNew(): void {
  applyStateObject(newState());
  tab.value = "head";
  playMenuCue("select");
  void rebuild(true);
}

function selectFaceTab(src: "10" | "09" | "roster"): void {
  faceTabKit.value = src;
  if (src === "10" || src === "09") void ensureKitLoaded(src);
  playMenuCue("move");
}

function selectHairSource(src: "10" | "09" | "roster" | "mascot"): void {
  hairTabSource.value = src;
  if (src === "10" || src === "09") void ensureKitLoaded(src);
  playMenuCue("move");
}

function selectOutfitTab(src: "10" | "09" | "roster" | "mascot"): void {
  outfitTabSource.value = src;
  if (src === "10" || src === "09") void ensureKitLoaded(src);
  playMenuCue("move");
}

function selectGearKit(kit: Creator2KitId): void {
  gearTabKit.value = kit;
  void ensureKitLoaded(kit);
  playMenuCue("move");
}

function selectInkKit(kit: Creator2KitId): void {
  inkTabKit.value = kit;
  void ensureKitLoaded(kit);
  playMenuCue("move");
}

/**
 * Seamlessly transition `state.body` into custom clothing kit `kit` while preserving the
 * wrestler's current body shape via the morph-based roster shape transfer (so editing
 * outfits/gear/ink on Triple H, Big Show, Eve, etc. keeps their exact body silhouette!).
 */
function ensureBodyOnKit(kit: Creator2KitId): void {
  if (state.body.src === kit) return;
  const prevSrc = state.body.src;
  const prevRoster = catalog.value && !isKit(prevSrc) && !isMascot(prevSrc) ? rosterById(catalog.value, prevSrc) : undefined;
  const prevSize = state.body.size ?? "mm";
  state.body = customBody(kit);
  if (catalog.value && prevSize in catalog.value.kits[kit].skin) {
    state.body.size = prevSize;
  }
  if (prevRoster) {
    state.bodyMorph.shapeSrc = prevRoster.id;
    state.bodyMorph.shapeAmount = 1;
    if (prevRoster.female && state.bodyMorph.feminine < 0.5) {
      state.bodyMorph.feminine = 0.85;
      state.body.size = "ms";
    }
  }
}

/** Seamlessly transition `state.head` into custom face kit `kit` while preserving hair & head morphs. */
function ensureHeadOnKit(kit: Creator2KitId): void {
  if (state.head.src === kit) return;
  const prevHair = state.head.hair;
  const prevSpecial = state.head.special;
  const prevSrc = state.head.src;
  const prevRoster = catalog.value && !isKit(prevSrc) ? rosterById(catalog.value, prevSrc) : undefined;
  state.head = {
    ...customHead(kit),
    hair: prevHair === "orig" ? (prevRoster ? `r:${prevRoster.id}` : "") : prevHair ?? "",
    special: prevSpecial ?? "",
  };
  if (prevRoster && !state.headMorph.shapeSrc) {
    state.headMorph.shapeSrc = prevRoster.id;
    state.headMorph.shapeAmount = 0.75;
  }
}

function pickRosterFace(id: string): void {
  const prevHair = state.head.hair;
  state.head = {
    src: id,
    hair: !prevHair || prevHair === "orig" || prevHair.startsWith("r:") ? "orig" : prevHair,
    special: "",
    layers: {},
  };
  playMenuCue("select");
  void rebuild(false);
}

function pickRosterOutfit(id: string): void {
  state.body = { src: id, layers: {} };
  // Clear roster body-shape morph if it pointed at the exact same roster body (avoid double-morph)
  if (state.bodyMorph.shapeSrc === id) {
    state.bodyMorph.shapeSrc = null;
    state.bodyMorph.shapeAmount = 0;
  }
  playMenuCue("select");
  void rebuild(false);
}

function pickMascotSuit(id: Creator2MascotId): void {
  state.body = { ...customBody(), src: id };
  state.head.special = MASCOT_HEAD_FOR[id];
  playMenuCue("select");
  void rebuild(true);
}

function applyBodyPreset(presetId: string): void {
  const next = bodyMorphFromPreset(presetId);
  state.bodyMorph = next;
  const def = BODY_PRESETS.find((p) => p.id === presetId);
  if (def?.baseSize && isKit(state.body.src) && catalog.value) {
    const kit = catalog.value.kits[state.body.src];
    const targetSize = def.baseSize in kit.skin ? def.baseSize : "mm";
    if (state.body.size !== targetSize) {
      state.body.size = targetSize;
      playMenuCue("select");
      void rebuild(false);
      return;
    }
  }
  stage.value?.fitRig(snapshotState());
  stats.value = stage.value?.getStats() ?? stats.value;
  persistCurrent();
  playMenuCue("select");
}

function onBodyShapeRoster(rosterId: string): void {
  if (!rosterId) {
    state.bodyMorph.shapeSrc = null;
    state.bodyMorph.shapeAmount = 0;
    stage.value?.fitRig(snapshotState());
    stats.value = stage.value?.getStats() ?? stats.value;
    persistCurrent();
    return;
  }
  const next = defaultBodyMorph();
  next.preset = `roster:${rosterId}`;
  next.shapeSrc = rosterId;
  next.shapeAmount = 1;
  const targetRoster = catalog.value ? rosterById(catalog.value, rosterId) : undefined;
  const currentRoster = catalog.value && !isKit(state.body.src) ? rosterById(catalog.value, state.body.src) : undefined;
  if (targetRoster?.female && !currentRoster?.female) {
    next.feminine = 0.75;
  }
  state.bodyMorph = next;
  playMenuCue("select");
  void rebuild(false);
}

function onBodyMorphInput(key: NumericBodyMorphKey, val: number): void {
  state.bodyMorph[key] = val;
  if (key !== "shapeAmount") state.bodyMorph.preset = "custom";
  stage.value?.fitRig(snapshotState());
  stats.value = stage.value?.getStats() ?? stats.value;
  persistCurrent();
}

function resetBodyMorph(): void {
  state.bodyMorph = defaultBodyMorph();
  state.height = 1;
  state.bulk = 1;
  stage.value?.fitRig(snapshotState());
  stats.value = stage.value?.getStats() ?? stats.value;
  persistCurrent();
  playMenuCue("toggle");
}

function applyHeadPreset(presetId: string): void {
  state.headMorph = headMorphFromPreset(presetId);
  stage.value?.fitRig(snapshotState());
  persistCurrent();
  playMenuCue("select");
}

function onHeadShapeRoster(rosterId: string): void {
  if (!rosterId) {
    state.headMorph.shapeSrc = null;
    state.headMorph.shapeAmount = 0;
    stage.value?.fitRig(snapshotState());
    persistCurrent();
    return;
  }
  const next = defaultHeadMorph();
  next.preset = `roster:${rosterId}`;
  next.shapeSrc = rosterId;
  next.shapeAmount = 1;
  state.headMorph = next;
  playMenuCue("select");
  void rebuild(false);
}

function onHeadMorphInput(key: NumericHeadMorphKey, val: number): void {
  state.headMorph[key] = val;
  if (key !== "shapeAmount") state.headMorph.preset = "custom";
  stage.value?.fitRig(snapshotState());
  persistCurrent();
}

function resetHeadMorph(): void {
  state.headMorph = defaultHeadMorph();
  stage.value?.fitRig(snapshotState());
  persistCurrent();
  playMenuCue("toggle");
}

function setHeadKitLayer(kit: Creator2KitId, key: string, id: string): void {
  ensureHeadOnKit(kit);
  setLayer(key, id);
}

function setBodyKitLayer(kit: Creator2KitId, key: string, id: string): void {
  ensureBodyOnKit(kit);
  setLayer(key, id);
}

function setKitMeshVariant(kit: Creator2KitId, kind: "jacket" | "pants", val: string): void {
  ensureBodyOnKit(kit);
  setMeshVariant(kind, val);
}

function setSkin(color: string | null): void {
  state.skin = color;
  void rebuild();
}

function setHairColor(color: string): void {
  state.hairColor = color;
  void rebuild();
}

function setHair(id: string): void {
  state.head.hair = id;
  state.head.special = "";
  void rebuild();
}

function setSpecialHead(id: string): void {
  state.head.special = id;
  void rebuild();
}

function setBodySize(sz: Creator2BodySize): void {
  state.body.size = sz;
  void rebuild();
}

function onProportionInput(field: "height" | "bulk", val: number): void {
  state[field] = val;
  stage.value?.fitRig(snapshotState());
  persistCurrent();
}

function setMeshVariant(kind: "jacket" | "pants", val: string): void {
  if (!bodyKit.value) return;
  if (kind === "jacket") {
    state.body.jacket = val;
    if (val && !bodyKit.value.jackets[val]?.includes(state.body.jtex ?? "")) {
      state.body.jtex = bodyKit.value.jackets[val]?.[0] ?? "";
    }
  } else {
    state.body.pants = val;
    if (val && !bodyKit.value.pants[val]?.includes(state.body.ptex ?? "")) {
      state.body.ptex = bodyKit.value.pants[val]?.[0] ?? "";
    }
  }
  void rebuild();
}

function setMeshTex(field: "jtex" | "ptex", tex: string): void {
  state.body[field] = tex;
  void rebuild();
}

function setMeshColor(field: "jcolor" | "pcolor", color: string | null): void {
  state.body[field] = color;
  void rebuild();
}

function setInkOver(over: boolean): void {
  state.inkOver = over;
  void rebuild();
}

function toggleCat(key: string, open: boolean): void {
  if (open) openCats.add(key);
  else openCats.delete(key);
}

function layerOfKey(key: string) {
  return layerMapOf(state, key)[key];
}

function isLayerSelected(cat: Creator2Category, optId: string): boolean {
  const cur = layerOfKey(cat.key);
  if (cur) return cur.id === optId;
  return Boolean(cat.required && cat.options[0]?.id === optId);
}

function categorySummary(_kit: Creator2KitId, cat: Creator2Category): string {
  const cur = layerOfKey(cat.key);
  if (!cur) return cat.required ? "Default" : "None";
  const idx = cat.options.findIndex((o) => o.id === cur.id);
  return idx >= 0 ? `No. ${idx + 1}` : "Custom";
}

function topCuts(kit: Creator2KitId, cat: Creator2Category): string[] {
  const prefixLen = kit === "10" ? 2 : 1;
  return [...new Set(cat.options.map((o) => o.id.slice(0, prefixLen)))];
}

function activeTopCut(kit: Creator2KitId, cat: Creator2Category): string {
  const prefixLen = kit === "10" ? 2 : 1;
  const cur = layerOfKey("top");
  return topCutByKit[kit] ?? cur?.id.slice(0, prefixLen) ?? topCuts(kit, cat)[0] ?? "";
}

function selectTopCut(kit: Creator2KitId, cat: Creator2Category, cut: string): void {
  topCutByKit[kit] = cut;
  const prefixLen = kit === "10" ? 2 : 1;
  const cur = layerOfKey("top");
  const same = cur && cat.options.find((o) => o.id === cut + cur.id.slice(prefixLen));
  if (same) setLayer("top", same.id);
}

function filteredCategoryOptions(kit: Creator2KitId, cat: Creator2Category): readonly Creator2Option[] {
  if (cat.key !== "top") return cat.options;
  const cut = activeTopCut(kit, cat);
  return cat.options.filter((o) => o.id.startsWith(cut));
}

function setLayer(key: string, id: string): void {
  const map = layerMapOf(state, key);
  if (!id) delete map[key];
  else map[key] = { id, color: map[key]?.color ?? null };
  void rebuild();
}

function setLayerColor(key: string, color: string | null): void {
  const map = layerMapOf(state, key);
  const cur = map[key];
  if (!cur) return;
  map[key] = { id: cur.id, color };
  void rebuild();
}

function hasAccessory(kit: Creator2KitId, id: string): boolean {
  return state.acc.some((a) => a.kit === kit && a.id === id);
}

function toggleAccessory(kit: Creator2KitId, id: string): void {
  const idx = state.acc.findIndex((a) => a.kit === kit && a.id === id);
  if (idx < 0) state.acc.push({ kit, id, color: null });
  else state.acc.splice(idx, 1);
  void rebuild();
}

function removeAccessory(idx: number): void {
  state.acc.splice(idx, 1);
  void rebuild();
}

function setAccessoryColor(idx: number, color: string | null): void {
  if (!state.acc[idx]) return;
  state.acc[idx].color = color;
  void rebuild();
}

function downloadBlob(data: BlobPart, filename: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function onRandomize(): void {
  if (!catalog.value) return;
  applyStateObject(randomizeState(catalog.value));
  playMenuCue("confirm");
  void rebuild(true);
}

function onSave(): void {
  const snap = snapshotState();
  const next = [...savedList.value];
  const idx = next.findIndex((m) => m.name === snap.name);
  if (idx < 0) next.unshift(snap);
  else next[idx] = snap;
  savedList.value = next;
  const ok = store.set("mine", next);
  downloadBlob(JSON.stringify(snap, null, 2), `${slugifyName(state.name)}.json`, "application/json");
  playMenuCue("confirm");
  flash(ok ? "SAVED TO ROSTER TAB AND FILE" : "SAVED AS FILE");
}

function loadSaved(entry: Creator2State): void {
  if (!catalog.value) return;
  const v = validateState(clonePlain(entry), catalog.value);
  if (!v) {
    flash(`${entry.name} USES UNAVAILABLE PARTS`, true);
    return;
  }
  applyStateObject(v);
  playMenuCue("select");
  void rebuild(true);
}

function deleteSaved(idx: number): void {
  const next = [...savedList.value];
  next.splice(idx, 1);
  savedList.value = next;
  store.set("mine", next);
  playMenuCue("back");
}

function triggerOpenFile(): void {
  fileInput.value?.click();
}

async function onOpenFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !catalog.value) return;
  try {
    const parsed = JSON.parse(await file.text());
    const v = validateState(parsed, catalog.value);
    if (!v) throw new Error("Invalid wrestler file");
    applyStateObject(v);
    playMenuCue("confirm");
    void rebuild(true);
  } catch {
    flash("THAT FILE IS NOT A SAVED WRESTLER", true);
  }
}

async function onCapture(): Promise<void> {
  if (!stage.value) return;
  const blob = await stage.value.capturePng();
  if (!blob) return;
  downloadBlob(blob, `${slugifyName(state.name)}.png`, "image/png");
  playMenuCue("confirm");
  flash(`SAVED ${slugifyName(state.name)}.png`);
}

async function onExportGlb(): Promise<void> {
  if (!stage.value || exporting.value) return;
  exporting.value = true;
  try {
    await lastBuild;
    const glb = await stage.value.exportGlb(state.name);
    const copy = new Uint8Array(glb.byteLength);
    copy.set(glb);
    downloadBlob(copy.buffer, `${slugifyName(state.name)}.glb`, "model/gltf-binary");
    playMenuCue("confirm");
    flash(`EXPORTED ${slugifyName(state.name)}.glb`);
  } catch (err) {
    console.error(err);
    flash(`EXPORT FAILED: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    exporting.value = false;
  }
}

function exitCreator(): void {
  playMenuCue("back");
  emit("back");
}

function handleMappedInput(input: NonNullable<ReturnType<typeof virtualInputFor>>): void {
  if (typing.value) return;
  if (input === "b") {
    exitCreator();
    return;
  }
  if (input === "l" || input === "r") {
    const idx = TABS.findIndex((t) => t.id === tab.value);
    const delta = input === "r" ? 1 : -1;
    selectTab(TABS[(idx + delta + TABS.length) % TABS.length].id);
    return;
  }
  if (input === "stickLeft") stage.value?.nudgeCamera(0.14, 0);
  else if (input === "stickRight") stage.value?.nudgeCamera(-0.14, 0);
  else if (input === "stickUp") stage.value?.nudgeCamera(0, -1.6);
  else if (input === "stickDown") stage.value?.nudgeCamera(0, 1.6);
}

function onKeyDown(event: KeyboardEvent): void {
  if (typing.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    exitCreator();
    return;
  }
  const input = virtualInputFor(event);
  if (!input) return;
  if (input === "b" || input === "l" || input === "r" || input.startsWith("stick")) {
    event.preventDefault();
    handleMappedInput(input);
  }
}

onMounted(async () => {
  window.addEventListener("keydown", onKeyDown);
  stopGamepad = pollGamepadBindings((binding) => {
    const input = virtualInputForBinding(binding);
    if (input) handleMappedInput(input);
  });

  try {
    const loadedCatalog = await dataStore.init();
    catalog.value = loadedCatalog;
    kitLoadedTick.value += 1;

    const savedCurrent = validateState(store.get("current", null), loadedCatalog);
    if (savedCurrent) {
      applyStateObject(savedCurrent);
    } else if (rosterById(loadedCatalog, "2010_Cena")) {
      applyStateObject({
        ...newState(),
        name: "John Cena",
        body: { src: "2010_Cena", layers: {} },
        head: { src: "2010_Cena", hair: "orig", special: "", layers: {} },
      });
    } else {
      applyStateObject(newState());
    }

    if (!stageCanvas.value) throw new Error("Stage canvas failed to mount");
    stage.value = new Creator2Stage(stageCanvas.value, dataStore);
    stageReady.value = true;
    await rebuild(true);
  } catch (err) {
    console.error(err);
    bootError.value = err instanceof Error ? err.message : String(err);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeyDown);
  stopGamepad?.();
  if (toastTimer != null) window.clearTimeout(toastTimer);
  stage.value?.dispose();
  stage.value = null;
});
</script>

<style scoped>
.c2-error {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  padding: 2rem;
  background: rgba(10, 12, 28, 0.92);
  text-align: center;
}

.c2-error h2 {
  color: var(--vpg-cfg-accent-danger);
  font-family: var(--vpg-font-display);
  letter-spacing: 0.08em;
}

/* ---------- Left-side VPG Configuration Menu Panel ---------- */
.c2-panel {
  position: absolute;
  top: 8.3rem;
  left: 1.5rem;
  bottom: 2.35rem;
  width: min(54%, 560px);
  z-index: 8;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--vpg-cfg-panel-bg);
  border: 3px solid var(--vpg-cfg-frame-border);
  box-shadow: 0 0 24px var(--vpg-cfg-frame-glow), inset 0 0 18px rgba(10, 14, 34, 0.7);
}

.c2-name-bar {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.65rem 0.9rem 0.55rem;
  background: rgba(18, 28, 68, 0.85);
  border-bottom: 1px solid rgba(204, 168, 255, 0.35);
}

.c2-name-input {
  width: 100%;
  background: transparent;
  border: 0;
  border-bottom: 2px solid rgba(182, 255, 116, 0.35);
  color: var(--vpg-cfg-crumb-primary);
  font-family: var(--vpg-font-display);
  font-size: clamp(1.15rem, 2vw, 1.55rem);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 0.1rem 0;
  outline: none;
}

.c2-name-input:focus {
  border-bottom-color: var(--vpg-cfg-crumb-primary);
}

.c2-billing {
  font-size: 0.74rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #9ec0ff;
}

/* ---------- Tabs ---------- */
.c2-tabs {
  flex: none;
  display: flex;
  overflow-x: auto;
  scrollbar-width: none;
  background: rgba(12, 20, 48, 0.95);
  border-bottom: 2px solid rgba(204, 168, 255, 0.45);
}

.c2-tab {
  flex: 1 0 auto;
  padding: 0.52rem 0.45rem;
  background: transparent;
  border: 0;
  border-bottom: 3px solid transparent;
  color: #9bb7e6;
  font-family: var(--vpg-font-pixel);
  font-size: 0.82rem;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.c2-tab:hover {
  color: #ffffff;
  background: rgba(54, 96, 178, 0.38);
}

.c2-tab[aria-selected="true"] {
  background: var(--vpg-cfg-bar-active);
  color: var(--vpg-cfg-text-active);
  border-bottom-color: var(--vpg-cfg-accent-lime);
}

/* ---------- Scrollable Body ---------- */
.c2-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0.85rem 0.95rem 1.4rem;
  scrollbar-color: rgba(204, 168, 255, 0.5) rgba(10, 14, 34, 0.6);
}

.c2-section {
  margin-bottom: 1rem;
}

.c2-heading {
  margin: 0.95rem 0 0.45rem;
  font-family: var(--vpg-font-display);
  font-size: 0.95rem;
  font-weight: 400;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--vpg-cfg-crumb-secondary);
}

.c2-heading:first-child {
  margin-top: 0;
}

.c2-subheading {
  margin: 0.65rem 0 0.35rem;
  font-family: var(--vpg-font-pixel);
  font-size: 0.76rem;
  font-weight: 400;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #9ec0ff;
}

.c2-toolbar,
.c2-row,
.c2-saved-row {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  margin-bottom: 0.55rem;
}

.c2-saved-list {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.c2-label {
  min-width: 6.2rem;
  font-size: 0.8rem;
  letter-spacing: 0.07em;
  color: #b7d2ff;
  text-transform: uppercase;
}

.c2-search,
.c2-select {
  flex: 1;
  min-width: 0;
  padding: 0.4rem 0.6rem;
  background: rgba(10, 18, 46, 0.94);
  border: 1px solid rgba(204, 168, 255, 0.5);
  color: var(--vpg-cfg-text);
  font-family: var(--vpg-font-pixel);
  font-size: 0.82rem;
  letter-spacing: 0.05em;
  outline: none;
}

.c2-search:focus,
.c2-select:focus {
  border-color: var(--vpg-cfg-accent-lime);
}

.c2-select option,
.c2-select optgroup {
  background: #101634;
  color: #f4f8ff;
}

.c2-range {
  flex: 1;
  accent-color: var(--vpg-cfg-accent-lime);
}

.c2-output {
  min-width: 3rem;
  text-align: right;
  font-size: 0.82rem;
  color: var(--vpg-cfg-accent-lime);
  font-variant-numeric: tabular-nums;
}

/* ---------- Buttons, Chips & Swatches ---------- */
.c2-bar-btn {
  padding: 0.42rem 0.72rem;
  background: var(--vpg-cfg-bar-idle);
  border: 1px solid rgba(204, 168, 255, 0.55);
  color: var(--vpg-cfg-text);
  font-family: var(--vpg-font-pixel);
  font-size: 0.78rem;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
}

.c2-bar-btn:hover:not(:disabled) {
  background: var(--vpg-cfg-bar-active);
  color: var(--vpg-cfg-text-active);
  border-color: #ffffff;
}

.c2-bar-btn:disabled {
  opacity: 0.48;
  cursor: default;
}

.c2-bar-btn--grow {
  flex: 1;
  text-align: left;
}

.c2-bar-btn--accent {
  border-left: 4px solid var(--vpg-cfg-accent-lime);
}

.c2-bar-btn--danger {
  border-color: rgba(255, 123, 141, 0.65);
  color: #ffb4be;
}

.c2-bar-btn--danger:hover:not(:disabled) {
  background: var(--vpg-cfg-bar-danger);
  color: var(--vpg-cfg-text-active);
}

.c2-bar-btn--export {
  background: linear-gradient(90deg, rgba(60, 122, 52, 0.96), rgba(44, 96, 42, 0.9));
  border-color: var(--vpg-cfg-accent-lime);
  color: #e9ffd1;
}

.c2-bar-btn--export:hover:not(:disabled) {
  background: var(--vpg-cfg-accent-lime);
  color: #0e1608;
}

.c2-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32rem;
  margin-bottom: 0.6rem;
}

.c2-chip {
  padding: 0.28rem 0.55rem;
  background: rgba(24, 48, 102, 0.85);
  border: 1px solid rgba(204, 168, 255, 0.45);
  color: #dce9ff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.74rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  cursor: pointer;
}

.c2-chip:hover {
  border-color: #ffffff;
  color: #ffffff;
}

.c2-chip[aria-pressed="true"] {
  background: var(--vpg-cfg-bar-active);
  color: var(--vpg-cfg-text-active);
  border-color: var(--vpg-cfg-accent-lime);
}

.c2-color-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.32rem;
  margin-bottom: 0.6rem;
}

.c2-swatch {
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.35);
  cursor: pointer;
}

.c2-swatch[aria-pressed="true"] {
  border-color: var(--vpg-cfg-accent-lime);
  box-shadow: 0 0 0 2px #0b1026, 0 0 0 4px var(--vpg-cfg-accent-lime);
}

.c2-color-input {
  width: 34px;
  height: 26px;
  padding: 1px;
  border: 1px solid rgba(204, 168, 255, 0.55);
  background: rgba(12, 18, 44, 0.9);
  cursor: pointer;
}

/* ---------- Option & Roster Thumbnail Grids ---------- */
.c2-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
  gap: 0.35rem;
  margin-bottom: 0.5rem;
}

.c2-grid--big {
  grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
}

.c2-tile {
  padding: 0;
  aspect-ratio: 1;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: rgba(20, 32, 68, 0.85);
  border: 2px solid rgba(170, 196, 255, 0.25);
  color: #c7d9ff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.7rem;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
}

.c2-tile:hover {
  border-color: var(--vpg-cfg-frame-border);
  color: #ffffff;
}

.c2-tile[aria-pressed="true"] {
  border-color: var(--vpg-cfg-accent-lime);
  box-shadow: 0 0 10px rgba(182, 255, 116, 0.45);
  background: rgba(44, 72, 42, 0.88);
  color: var(--vpg-cfg-accent-lime);
}

.c2-tile img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
  display: block;
}

.c2-tile--roster {
  aspect-ratio: auto;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  text-align: center;
}

.c2-tile--roster img {
  height: auto;
  aspect-ratio: 1;
  object-fit: cover;
  image-rendering: auto;
}

.c2-tile__label {
  display: block;
  padding: 0.22rem 0.2rem 0.28rem;
  font-size: 0.68rem;
  line-height: 1.15;
  overflow-wrap: anywhere;
}

/* ---------- Collapsible Categories ---------- */
.c2-details {
  border-top: 1px solid rgba(204, 168, 255, 0.28);
}

.c2-details:last-of-type {
  border-bottom: 1px solid rgba(204, 168, 255, 0.28);
}

.c2-summary {
  cursor: pointer;
  padding: 0.55rem 0.25rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.84rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--vpg-cfg-text);
  list-style: none;
}

.c2-summary::-webkit-details-marker {
  display: none;
}

.c2-summary__val {
  color: var(--vpg-cfg-accent-amber);
  font-size: 0.74rem;
}

.c2-details__body {
  padding: 0.2rem 0 0.75rem;
}

/* ---------- Notes & Extras ---------- */
.c2-note {
  padding: 0.7rem 0.85rem;
  margin-bottom: 0.8rem;
  background: rgba(24, 38, 86, 0.78);
  border-left: 4px solid var(--vpg-cfg-crumb-secondary);
}

.c2-note p,
.c2-hint,
.c2-empty {
  margin: 0 0 0.55rem;
  font-size: 0.76rem;
  line-height: 1.4;
  letter-spacing: 0.05em;
  color: #cfe0ff;
}

.c2-acc-active {
  padding: 0.45rem 0.55rem;
  margin-bottom: 0.55rem;
  background: rgba(18, 30, 68, 0.78);
  border: 1px solid rgba(204, 168, 255, 0.35);
}

.c2-acc-thumb {
  width: 38px;
  height: 38px;
  object-fit: contain;
  background: rgba(10, 14, 34, 0.8);
}

.c2-acc-name {
  flex: 1;
  font-size: 0.78rem;
  letter-spacing: 0.06em;
}

/* ---------- Footer ---------- */
.c2-footer {
  flex: none;
  display: flex;
  gap: 0.4rem;
  padding: 0.55rem 0.75rem;
  background: rgba(10, 16, 40, 0.96);
  border-top: 2px solid rgba(204, 168, 255, 0.4);
}

.c2-footer .c2-bar-btn {
  flex: 1 1 auto;
  text-align: center;
  padding: 0.45rem 0.35rem;
}

/* ---------- Stage HUD Controls & Pills ---------- */
.c2-stage-controls {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.35rem;
}

.c2-btn-group {
  display: flex;
}

.c2-btn-group .c2-hud-btn + .c2-hud-btn {
  margin-left: -1px;
}

.c2-hud-btn {
  padding: 0.24rem 0.48rem;
  border: 1px solid rgba(208, 172, 255, 0.45);
  background: rgba(12, 8, 30, 0.86);
  color: #cbb8ea;
  font-family: var(--vpg-font-pixel);
  font-size: 0.72rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
  cursor: pointer;
}

.c2-hud-btn[aria-pressed="true"] {
  position: relative;
  border-color: rgba(182, 255, 116, 0.78);
  background: rgba(38, 58, 34, 0.94);
  color: #c2ff7e;
}

.c2-hud-btn:hover {
  color: #ffffff;
  border-color: #ffffff;
  position: relative;
}

.c2-pill {
  padding: 0.22rem 0.55rem;
  background: rgba(10, 14, 34, 0.88);
  border: 1px solid rgba(204, 168, 255, 0.45);
  color: #e8f1ff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.72rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.c2-pill--name {
  border-color: var(--vpg-cfg-accent-lime);
  color: var(--vpg-cfg-accent-lime);
}

.c2-pill--dim {
  color: #a9c2eb;
}

.c2-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
}

@media (max-width: 900px) {
  .c2-panel {
    width: calc(50% - 1.5rem);
    left: 0.75rem;
  }
}
</style>
