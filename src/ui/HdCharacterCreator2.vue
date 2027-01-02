<!--
  HD Character Creator 2 — Vite + Vue 3 + TypeScript + Babylon.js 9.x.
  Matches VPG's original & HD Character Creator layout and 17 Appearance
  categories (`data/creator/menus.json`) using `src/ui/configuration-menus/`,
  with one roster entry per wrestler (their newest version), wrestlers built
  from the unified base meshes when those are installed (these have their own
  17-category menu with 75 sliders, `src/content/creator2Menu.ts`),
  morph-based body & head shaping, unified Body skin tone, dedicated Face eye
  colour, separated clothing meshes/textures, and live `Creator Parts 2`
  catalog integration.
-->
<template>
  <ConfigScreenShell
    aria-label="HD Character Creator 2"
    :screen-class="`c2-screen c2-screen--${screen}`"
    :toast-message="toastMessage"
    :toast-error="toastError"
    @pointermove="ignoreHover = false"
  >
    <!-- Boot error fallback -->
    <div v-if="bootError" class="caw-error" role="alert">
      <h2>HD CHARACTER CREATOR 2 COULD NOT START</h2>
      <p>{{ bootError }}</p>
      <ConfigMenuBar active @click="exitCreator">BACK TO MENU</ConfigMenuBar>
    </div>

    <template v-else>
      <!-- Persistent 3D Stage Host (repositions seamlessly across screens with zero WebGL reset) -->
      <ConfigPreviewBooth
        :layout="boothLayout"
        :center-x="boothCenterX"
        :loading="!stageReady || loadingParts"
        :loading-label="loadingLabel"
      >
        <canvas
          ref="stageCanvas"
          class="stage-canvas"
          :data-ready="stageReady && !loadingParts"
          :data-unified="stats?.unified ? state.unified?.sex : undefined"
          :data-bones="stats?.bones"
          :data-collar-gap-mm="stats?.collarGapMm?.toFixed(4)"
          :data-ground-mm="stats?.groundMm?.toFixed(4)"
          :data-wrestler="isKit(state.body.src) ? undefined : state.body.src"
          :data-entrance="state.unified ? state.unified.previewEntrance : undefined"
          aria-label="3D Wrestler preview. Drag to orbit, scroll to zoom."
        />
        <Creator2SculptPins v-if="screen === 'sculpt'" :sculpt="sculpt" :canvas="stageCanvas" />

        <template #hud-controls>
          <div class="c2-stage-controls" @mousedown.prevent>
            <template v-if="screen === 'sculpt'">
              <div class="c2-btn-group" role="group" aria-label="Camera">
                <button
                  v-for="v in SCULPT_VIEWS"
                  :key="v.id"
                  type="button"
                  class="c2-hud-btn"
                  :aria-pressed="sculpt.view === v.id"
                  @click="sculpt.setView(v.id)"
                >
                  {{ v.label }}
                </button>
              </div>
              <div class="c2-btn-group" role="group" aria-label="Show">
                <button type="button" class="c2-hud-btn" :aria-pressed="sculpt.pinsShown" @click="sculpt.togglePins()">PINS</button>
                <button type="button" class="c2-hud-btn" :aria-pressed="!sculpt.gearHidden" @click="sculpt.toggleGear()">{{ sculpt.mode === "body" ? "3D GEAR" : "HAIR" }}</button>
              </div>
            </template>
            <div v-else class="c2-btn-group" role="group" aria-label="Camera">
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

            <div v-if="screen === 'roster' && calibrating && canCompare" class="c2-btn-group" role="group" aria-label="Calibration shape">
              <button type="button" class="c2-hud-btn" :aria-pressed="!slidersOnly" @click="compareFit(false)">REFERENCE</button>
              <button type="button" class="c2-hud-btn" :aria-pressed="slidersOnly" @click="compareFit(true)">SLIDERS ONLY</button>
            </div>
            <div v-else-if="state.unified && screen !== 'sculpt'" class="c2-btn-group" role="group" aria-label="Attire preview">
              <button
                type="button"
                class="c2-hud-btn"
                :aria-pressed="!state.unified.previewEntrance"
                @click="setEntrancePreview(false)"
              >
                RING
              </button>
              <button
                type="button"
                class="c2-hud-btn"
                :aria-pressed="state.unified.previewEntrance"
                @click="setEntrancePreview(true)"
              >
                ENTRANCE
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

            <button
              v-if="canSculpt"
              type="button"
              class="c2-hud-btn c2-hud-btn--sculpt"
              data-open-sculpt
              @click="openSculpt('face')"
            >
              FACE SCULPT
            </button>
            <button
              v-if="canSculpt"
              type="button"
              class="c2-hud-btn c2-hud-btn--sculpt"
              data-open-body-sculpt
              @click="openSculpt('body')"
            >
              BODY SCULPT
            </button>
          </div>
        </template>

        <template #hud-bottom>
          <template v-if="screen === 'sculpt'">
            <span class="booth-pill booth-pill--name">{{ sculpt.original ? "ORIGINAL" : sculpt.region.label }}</span>
            <template v-if="!sculpt.original">
              <span class="booth-pill">DRAG &harr; {{ sculpt.drag.across.label }}</span>
              <span class="booth-pill">DRAG &varr; {{ sculpt.drag.up.label }}</span>
              <span class="booth-pill">WHEEL ON PIN: {{ sculpt.region.drag.depth.label }}</span>
              <span class="booth-pill booth-pill--dim">SHIFT: FINE</span>
            </template>
          </template>
          <template v-else>
            <span v-if="stats" class="booth-pill">VPG RIG 2.0 &middot; {{ stats.bones }} BONES</span>
            <span class="booth-pill booth-pill--name">{{ state.name || "WRESTLER" }}</span>
            <span class="booth-pill booth-pill--dim">{{ billingText }}</span>
            <span v-if="stats" class="booth-pill booth-pill--dim">{{ stats.meshes }}M &middot; {{ stats.triangles }}T</span>
          </template>
        </template>
      </ConfigPreviewBooth>

      <!-- Top-left Retro Breadcrumb Header + top-right BACK bar -->
      <ConfigBreadcrumbHeader
        :top="topBreadcrumb"
        :second="secondBreadcrumb"
        :third="thirdBreadcrumb"
        :root-scale="screen === 'roster' || screen === 'options'"
        :back-active="isBackFocused"
        @back="handleBackAction"
        @back-hover="focusBackByMouse"
      />

      <!-- ========================================================= SCREEN 0: ROSTER SELECT -->
      <section v-if="screen === 'roster'" class="layer-split-left" aria-label="Select Wrestler">
        <div class="roster-toolbar">
          <label class="retro-search">
            <input
              ref="rosterSearchInput"
              v-model="rosterSearch"
              type="search"
              class="retro-search__input"
              placeholder="SEARCH ROSTER (/)"
              aria-label="Search wrestlers"
              autocomplete="off"
              spellcheck="false"
              @focus="typing = true"
              @blur="typing = false"
            />
          </label>
          <span class="roster-count">{{ calibrating ? calibrationEntries.length + ' FITS' : wrestlerChoices.length + ' WRESTLERS' }}</span>
        </div>

        <div ref="rosterListEl" class="menu-stack menu-stack--scroll" role="listbox" aria-label="Wrestlers">
          <ConfigMenuBar
            v-for="(item, idx) in rosterMenuItems"
            :key="item.key"
            variant="roster"
            role="option"
            :active="!rosterFocusBack && rosterCursor === idx"
            :accent-left="item.kind === 'create'"
            :aria-selected="!rosterFocusBack && rosterCursor === idx"
            :data-wrestler-id="item.wrestlerId"
            :data-calibration-id="item.fit?.id"
            @mouseenter="hoverRoster(idx)"
            @click="activateRoster(idx)"
          >
            <span class="game-bar__label">{{ item.label }}</span>
            <span v-if="item.badge" class="bar-tag" :class="`bar-tag--${item.badgeTone ?? 'new'}`">{{ item.badge }}</span>
            <span v-else-if="item.slot" class="bar-slot">{{ String(item.slot).padStart(2, "0") }}</span>
          </ConfigMenuBar>
          <p v-if="rosterMenuItems.length <= 1" class="retro-note">
            NO WRESTLERS MATCH &ldquo;{{ rosterSearch }}&rdquo;.
          </p>
        </div>
      </section>

      <!-- ========================================================= SCREEN 1: CHARACTER OPTIONS -->
      <section v-else-if="screen === 'options'" class="layer-split-left layer-split-left--center" aria-label="Character Options">
        <div class="options-meta">
          <span class="options-meta__name">{{ state.name || "NEW CHALLENGER" }}</span>
          <span class="options-meta__sub">
            {{ billingText }}
            <span v-if="activeSaved" class="bar-tag bar-tag--new">{{ activeSaved.source === "game" ? "GAME" : "SAVED" }}</span>
          </span>
        </div>

        <nav class="menu-stack menu-stack--options" aria-label="Character options menu">
          <ConfigMenuBar
            v-for="(opt, idx) in optionMenuItems"
            :key="opt.id"
            variant="option"
            :active="!optionsFocusBack && optionsCursor === idx"
            :data-option-id="opt.id"
            @mouseenter="optionsFocusBack = false; optionsCursor = idx"
            @click="activateOption(idx)"
          >
            {{ opt.label }}
          </ConfigMenuBar>
        </nav>
      </section>

      <!-- ========================================================= SCREEN 2: APPEARANCE HUB (2 COLUMNS) -->
      <section v-else-if="screen === 'appearance'" class="layer-appearance" aria-label="Appearance categories">
        <nav class="app-col app-col--left" aria-label="Body and attire categories">
          <ConfigMenuBar
            v-for="(cat, idx) in leftCategories"
            :key="cat.id"
            variant="category"
            :active="appearanceFocus.zone === 'left' && appearanceFocus.index === idx"
            :data-appearance-cat="cat.id"
            @mouseenter="appearanceFocus = { zone: 'left', index: idx }"
            @click="openAppearanceCategory(cat)"
          >
            {{ cat.label }}
          </ConfigMenuBar>
        </nav>

        <nav class="app-col app-col--right" aria-label="Gear and entrance categories">
          <ConfigMenuBar
            v-for="(cat, idx) in rightCategories"
            :key="cat.id"
            variant="category"
            :active="appearanceFocus.zone === 'right' && appearanceFocus.index === idx"
            :gap-before="cat.gapBefore"
            :data-appearance-cat="cat.id"
            @mouseenter="appearanceFocus = { zone: 'right', index: idx }"
            @click="openAppearanceCategory(cat)"
          >
            {{ cat.label }}
          </ConfigMenuBar>
        </nav>
      </section>

      <!-- ========================================================= SCREEN 2B: APPEARANCE DETAIL -->
      <section v-else-if="screen === 'appearanceDetail' && activeCategory" class="layer-left-rail" aria-label="Edit appearance category">
        <div ref="detailScrollEl" class="detail-scroll">
          <div class="menu-stack menu-stack--rail">
            <template v-for="(row, idx) in detailRows" :key="row.key">
              <Creator2SliderRow
                v-if="row.slider"
                :slider-key="row.slider"
                :label="row.label"
                :value="state.unified?.sliders[row.slider] ?? 0"
                :active="!detailFocusBack && detailCursor === idx"
                :data-row-active="!detailFocusBack && detailCursor === idx"
                @mouseenter="hoverDetail(idx)"
                @pointerdown="detailFocusBack = false; detailCursor = idx"
                @change="setSlider(row.slider, $event)"
                @commit="commitSlider(row.slider)"
                @reset="resetSliders([row.slider])"
              />
              <ConfigMenuBar
                v-else
                :data-row-active="!detailFocusBack && detailCursor === idx"
                :as="row.picker || row.enter || row.action ? 'button' : 'div'"
                :aria-haspopup="row.picker ? 'dialog' : undefined"
                variant="value"
                :active="!detailFocusBack && detailCursor === idx"
                :data-field-row="row.key"
                @mouseenter="hoverDetail(idx)"
                @click="activateDetailRow(row)"
              >
                <span class="game-bar__k">{{ row.label }}</span>
                <span class="game-bar__v">
                  <span
                    v-if="row.swatch !== undefined"
                    class="mini-swatch"
                    :class="{ 'mini-swatch--default': !row.swatch }"
                    :style="{ backgroundColor: row.swatch ?? 'transparent' }"
                  />
                  <button
                    v-if="row.step"
                    type="button"
                    class="arrow-btn"
                    :aria-label="`Previous ${row.label}`"
                    @click.stop="row.step(-1)"
                  >&#9664;</button>
                  <span class="val-text">{{ row.display }}</span>
                  <span v-if="row.enter" aria-hidden="true">&#9654;</span>
                  <button
                    v-if="row.step"
                    type="button"
                    class="arrow-btn"
                    :aria-label="`Next ${row.label}`"
                    @click.stop="row.step(1)"
                  >&#9654;</button>
                </span>
              </ConfigMenuBar>
            </template>
          </div>

          <!-- Inline Body Morph Sliders (BODY category) -->
          <div v-if="!state.unified && activeCategory.id === 'body'" class="morph-panel" aria-label="Body morph sliders">
            <div class="morph-panel__head">
              <span>BODY MORPHS</span>
              <button type="button" class="mini-action" @click="resetBodyMorph">RESET</button>
            </div>
            <div v-if="state.bodyMorph.shapeSrc" class="morph-row">
              <label for="c2-body-blend">SHAPE BLEND</label>
              <input
                id="c2-body-blend"
                type="range"
                min="0"
                max="1"
                step="0.02"
                :value="state.bodyMorph.shapeAmount"
                @input="onBodyMorphInput('shapeAmount', +($event.target as HTMLInputElement).value)"
              />
              <output>{{ Math.round(state.bodyMorph.shapeAmount * 100) }}%</output>
            </div>
            <div class="morph-row">
              <label for="c2-height">HEIGHT</label>
              <input
                id="c2-height"
                type="range"
                min="0.8"
                max="1.2"
                step="0.01"
                :value="state.height"
                @input="onProportionInput('height', +($event.target as HTMLInputElement).value)"
                @change="stage?.frame()"
              />
              <output>{{ Math.round(state.height * 100) }}%</output>
            </div>
            <div class="morph-row">
              <label for="c2-bulk">WIDTH</label>
              <input
                id="c2-bulk"
                type="range"
                min="0.8"
                max="1.2"
                step="0.01"
                :value="state.bulk"
                @input="onProportionInput('bulk', +($event.target as HTMLInputElement).value)"
                @change="stage?.frame()"
              />
              <output>{{ Math.round(state.bulk * 100) }}%</output>
            </div>
            <div v-for="sl in BODY_MORPH_SLIDERS" :key="sl.key" class="morph-row">
              <label :for="`c2-bm-${sl.key}`">{{ sl.label }}</label>
              <input
                :id="`c2-bm-${sl.key}`"
                type="range"
                :min="sl.min"
                :max="sl.max"
                step="0.02"
                :value="state.bodyMorph[sl.key]"
                @input="onBodyMorphInput(sl.key, +($event.target as HTMLInputElement).value)"
              />
              <output>{{ Math.round(state.bodyMorph[sl.key] * 100) }}%</output>
            </div>
          </div>

          <!-- Inline Head Shape Morph Sliders (HEAD category) -->
          <div v-if="!state.unified && activeCategory.id === 'head'" class="morph-panel" aria-label="Head morph sliders">
            <div class="morph-panel__head">
              <span>HEAD SHAPE MORPHS</span>
              <button type="button" class="mini-action" @click="resetHeadMorph">RESET</button>
            </div>
            <div v-if="state.headMorph.shapeSrc" class="morph-row">
              <label for="c2-head-blend">SHAPE BLEND</label>
              <input
                id="c2-head-blend"
                type="range"
                min="0"
                max="1"
                step="0.02"
                :value="state.headMorph.shapeAmount"
                @input="onHeadMorphInput('shapeAmount', +($event.target as HTMLInputElement).value)"
              />
              <output>{{ Math.round(state.headMorph.shapeAmount * 100) }}%</output>
            </div>
            <div v-for="sl in HEAD_MORPH_SLIDERS" :key="sl.key" class="morph-row">
              <label :for="`c2-hm-${sl.key}`">{{ sl.label }}</label>
              <input
                :id="`c2-hm-${sl.key}`"
                type="range"
                min="-1"
                max="1"
                step="0.02"
                :value="state.headMorph[sl.key]"
                @input="onHeadMorphInput(sl.key, +($event.target as HTMLInputElement).value)"
              />
              <output>{{ Math.round(state.headMorph[sl.key] * 100) }}%</output>
            </div>
          </div>

          <!-- Equipped Accessories list (HATS / CAPS, MASKS / ETC, WEAPONS / PROPS) -->
          <div v-if="equippedAccessoriesInCategory.length" class="morph-panel" aria-label="Equipped accessories">
            <div class="morph-panel__head">
              <span>EQUIPPED ({{ equippedAccessoriesInCategory.length }})</span>
            </div>
            <div v-for="eq in equippedAccessoriesInCategory" :key="`${eq.acc.kit}:${eq.acc.id}`" class="equipped-row">
              <span class="equipped-row__name">{{ eq.label }}</span>
              <div class="equipped-row__actions">
                <input
                  type="color"
                  class="mini-color"
                  :value="eq.acc.color || '#888888'"
                  :aria-label="`Colour for ${eq.label}`"
                  @change="setAccessoryColor(eq.index, ($event.target as HTMLInputElement).value)"
                />
                <button v-if="eq.acc.color" type="button" class="mini-action" @click="setAccessoryColor(eq.index, null)">ORIG</button>
                <button type="button" class="mini-action mini-action--danger" @click="removeAccessory(eq.index)">REMOVE</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- ========================================================= SCREEN 2C: FACE AND BODY SCULPT -->
      <Creator2SculptPanel
        v-else-if="screen === 'sculpt'"
        class="layer-left-rail"
        :sculpt="sculpt"
        :back-focused="sculptFocusBack"
        :ignore-hover="ignoreHover"
        @focus-row="sculptFocusBack = false"
      />

      <!-- ========================================================= SCREEN 3: PROFILE & EXPORT -->
      <section v-else-if="screen === 'profile'" class="layer-left-rail" aria-label="Wrestler profile and export">
        <div class="menu-stack menu-stack--rail detail-scroll">
          <ConfigMenuBar
            as="div"
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'name'"
            @mouseenter="focusProfileRow('name')"
          >
            <span class="game-bar__k">NAME</span>
            <span class="game-bar__v">
              <input
                ref="profileNameInput"
                v-model="state.name"
                type="text"
                maxlength="28"
                class="inline-text"
                aria-label="Wrestler name"
                spellcheck="false"
                @focus="typing = true"
                @blur="typing = false"
                @input="persistCurrent()"
              />
            </span>
          </ConfigMenuBar>

          <ConfigMenuBar
            as="div"
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'height'"
            @mouseenter="focusProfileRow('height')"
          >
            <span class="game-bar__k">HEIGHT</span>
            <span class="game-bar__v">
              <button type="button" class="arrow-btn" aria-label="Shorter" @click.stop="nudgeProportion('height', -0.02)">&#9664;</button>
              <span class="val-text">{{ state.unified ? state.unified.sliders.height : `${Math.round(state.height * 100)}%` }}</span>
              <button type="button" class="arrow-btn" aria-label="Taller" @click.stop="nudgeProportion('height', 0.02)">&#9654;</button>
            </span>
          </ConfigMenuBar>

          <ConfigMenuBar
            v-if="!state.unified"
            as="div"
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'width'"
            @mouseenter="focusProfileRow('width')"
          >
            <span class="game-bar__k">WIDTH</span>
            <span class="game-bar__v">
              <button type="button" class="arrow-btn" aria-label="Slimmer" @click.stop="nudgeProportion('bulk', -0.02)">&#9664;</button>
              <span class="val-text">{{ Math.round(state.bulk * 100) }}%</span>
              <button type="button" class="arrow-btn" aria-label="Wider" @click.stop="nudgeProportion('bulk', 0.02)">&#9654;</button>
            </span>
          </ConfigMenuBar>

          <ConfigMenuBar
            v-if="gameSavesAvailable"
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'destination'"
            @mouseenter="focusProfileRow('destination')"
            @click="toggleSaveDestination"
          >
            <span class="game-bar__k">SAVE DESTINATION</span>
            <span class="game-bar__v">
              <button type="button" class="arrow-btn" aria-label="Switch save destination" @click.stop="toggleSaveDestination">&#9664;</button>
              <span class="val-text">{{ effectiveSaveDestination === "game" ? "SAVE TO GAME" : "SAVE TO MY SAVES" }}</span>
              <button type="button" class="arrow-btn" aria-label="Switch save destination" @click.stop="toggleSaveDestination">&#9654;</button>
            </span>
          </ConfigMenuBar>

          <ConfigMenuBar
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'save'"
            @mouseenter="focusProfileRow('save')"
            @click="onSave"
          >
            <span class="game-bar__k">SAVE WRESTLER</span>
            <span class="game-bar__v"><span class="val-text">{{ effectiveSaveDestination === "game" ? "GAME + JSON" : "ROSTER + JSON" }}</span></span>
          </ConfigMenuBar>

          <ConfigMenuBar
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'open'"
            @mouseenter="focusProfileRow('open')"
            @click="triggerOpenFile"
          >
            <span class="game-bar__k">OPEN JSON FILE</span>
            <span class="game-bar__v"><span class="val-text">IMPORT</span></span>
          </ConfigMenuBar>

          <ConfigMenuBar
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'randomize'"
            @mouseenter="focusProfileRow('randomize')"
            @click="onRandomize"
          >
            <span class="game-bar__k">RANDOMIZE</span>
            <span class="game-bar__v"><span class="val-text">CUSTOM KIT</span></span>
          </ConfigMenuBar>

          <ConfigMenuBar
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'picture'"
            @mouseenter="focusProfileRow('picture')"
            @click="onCapturePng"
          >
            <span class="game-bar__k">TAKE PICTURE</span>
            <span class="game-bar__v"><span class="val-text">PNG</span></span>
          </ConfigMenuBar>

          <ConfigMenuBar
            variant="value"
            :active="!profileFocusBack && currentProfileRowId === 'export'"
            @mouseenter="focusProfileRow('export')"
            @click="onExportGlb"
          >
            <span class="game-bar__k">EXPORT VPG RIG 2.0</span>
            <span class="game-bar__v"><span class="val-text">{{ exporting ? "EXPORTING…" : "GLB" }}</span></span>
          </ConfigMenuBar>

          <ConfigMenuBar
            v-if="canDeleteActiveSaved"
            variant="value"
            danger
            :active="!profileFocusBack && currentProfileRowId === 'delete'"
            @mouseenter="focusProfileRow('delete')"
            @click="deleteCurrentSaved"
          >
            <span class="game-bar__k">{{ activeSaved?.source === "game" ? "DELETE GAME WRESTLER" : "DELETE SAVED WRESTLER" }}</span>
            <span class="game-bar__v"><span class="val-text">REMOVE</span></span>
          </ConfigMenuBar>

          <input ref="fileInput" type="file" accept=".json" class="c2-sr-only" @change="onOpenFile" />
        </div>
      </section>

      <!-- ========================================================= VISUAL QUICK PICKER MODAL -->
      <div
        v-if="picker"
        class="picker-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="picker.title"
        @click.self="closePicker"
      >
        <div class="picker-box">
          <div class="picker-box__head">
            <h3>{{ picker.title }}</h3>
            <span>{{ filteredPickerItems.length }} ITEMS</span>
            <button type="button" class="picker-close" aria-label="Close picker" @click="closePicker">&times;</button>
          </div>

          <div v-if="picker.tabs.length > 1" class="picker-tabs" role="tablist" aria-label="Subcategories">
            <button
              v-for="tab in picker.tabs"
              :key="tab.id"
              type="button"
              role="tab"
              :aria-selected="picker.activeTab === tab.id"
              @click="selectPickerTab(tab.id)"
            >
              {{ tab.label }}
            </button>
          </div>

          <div v-if="picker.isColour" class="picker-colour-bar">
            <label class="picker-custom-colour">
              <span>CUSTOM COLOUR</span>
              <input
                type="color"
                :value="picker.customColor || '#c4846d'"
                @change="chooseCustomColor(($event.target as HTMLInputElement).value)"
              />
            </label>
          </div>
          <div v-else-if="picker.items.length > 10" class="picker-search-bar">
            <input
              v-model="picker.query"
              type="search"
              class="retro-search__input"
              placeholder="FILTER OPTIONS..."
              aria-label="Filter options"
              @focus="typing = true"
              @blur="typing = false"
            />
          </div>

          <div
            ref="pickerGridEl"
            class="picker-grid"
            :class="{
              'picker-grid--swatches': picker.isColour,
              'picker-grid--thumbs': !picker.isColour && picker.hasThumbs,
            }"
          >
            <button
              v-for="(item, idx) in filteredPickerItems"
              :key="item.id"
              type="button"
              class="picker-cell"
              :class="{
                'picker-cell--active': pickerCursor === idx,
                'picker-cell--current': item.selected,
                'picker-cell--thumb': !picker.isColour && picker.hasThumbs,
              }"
              :aria-pressed="item.selected"
              @mouseenter="!ignoreHover && (pickerCursor = idx)"
              @click="choosePickerItem(item)"
            >
              <span
                v-if="item.colour !== undefined"
                class="picker-cell__swatch"
                :class="{ 'picker-cell__swatch--default': !item.colour }"
                :style="{ backgroundColor: item.colour ?? 'transparent' }"
              />
              <img
                v-else-if="item.thumb"
                :src="item.thumb"
                alt=""
                class="picker-cell__img"
                loading="lazy"
              />
              <span class="picker-cell__label">{{ item.label }}</span>
            </button>
            <p v-if="!filteredPickerItems.length" class="picker-empty">NO MATCHING OPTIONS.</p>
          </div>
        </div>
      </div>

      <ChoiceDialog
        v-if="choice"
        :title="choice.title"
        :message="choice.message"
        :options="choice.options.map((o) => o.label)"
        :cursor="choiceCursor"
        @focus="choiceCursor = $event"
        @choose="choose"
        @cancel="cancelChoice"
      />

      <!-- Bottom N64 Controller Hint Bar -->
      <ConfigControllerBar :hints="controllerHints" />
    </template>
  </ConfigScreenShell>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { hasLegacyQuery } from "@/app/viewerHash";
import { playMenuCue } from "@/audio/menuAudio";
import {
  isInteractivePointerTarget,
  pollGamepadBindings,
  virtualInputFor,
  virtualInputForBinding,
  type VirtualInput,
} from "@/input/VirtualController";
import {
  APPEARANCE_LEFT_CATEGORIES,
  APPEARANCE_RIGHT_CATEGORIES,
  moveAppearanceFocus,
  type AppearanceFocus,
} from "@/content/characterMenus";
import {
  UNIFIED_LEFT_CATEGORIES,
  UNIFIED_RIGHT_CATEGORIES,
  menuLabel,
  menuSliders,
  resolveMenuPath,
  type UnifiedMenuOption,
} from "@/content/creator2Menu";
import {
  MASCOT_HEAD_LABELS,
  MASCOT_SUIT_DEFS,
  deduplicateRoster,
  indexCreator2Parts,
  loadCreator2PartsCatalog,
  unifiedPartId,
  type Creator2PartItem,
  type Creator2PartsCatalogFile,
  type DeduplicatedRosterWrestler,
  type UnifiedPartKind,
} from "@/content/creator2Catalog";
import {
  PAINTED_HAIR,
  applyUnifiedQuery,
  calibrationState,
  clampSlider,
  femaleBaseMorph,
  findRosterEntry,
  newUnifiedBase,
  parseUnifiedQuery,
  switchUnifiedSex,
  unifiedStateFromPreset,
  type CalibrationEntry,
  type UnifiedManifest,
  type UnifiedPick,
  type UnifiedQuery,
  type UnifiedSex,
  type UnifiedSliderKey,
} from "@/content/creator2Unified";
import { isPairedSlider } from "@/content/creator2Sliders";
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
  EYE_COLOURS,
  HAIR_COLOURS,
  JACKET_NAMES,
  MASCOT_HEAD_FOR,
  PANTS_NAMES,
  SIZES,
  SKIN_COLOURS,
  SWATCH_COLOURS,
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
  type Creator2KitId,
  type Creator2MascotId,
  type Creator2State,
  type Creator2ViewId,
} from "@/content/creator2Types";
import { Creator2Stage, type Creator2StageStats } from "@/render/character/Creator2Stage";
import {
  freeCreator2Name,
  planCreator2Save,
  readGameCreator2,
  readSavedCreator2,
  removeSavedCreator2,
  writeSavedCreator2,
  type Creator2SaveSource,
  type SavedCreator2,
  type SavedCreator2Ref,
} from "@/save/creator2Saves";
import {
  deleteCreator2FromGame,
  effectiveSaveDestination,
  gameCreator2Records,
  gameSavesAvailable,
  refreshGameSaves,
  saveCreator2ToGame,
  setSaveDestination,
} from "@/save/gameSaves";
import { UNFINISHED_CREATOR2_KEY } from "@/save/imageStore";
import { onPlayerData } from "@/save/playerData";
import ChoiceDialog from "@/ui/ChoiceDialog.vue";
import Creator2SculptPanel from "@/ui/Creator2SculptPanel.vue";
import Creator2SculptPins from "@/ui/Creator2SculptPins.vue";
import Creator2SliderRow from "@/ui/Creator2SliderRow.vue";
import type { SculptMode } from "@/content/creator2Sculpt";
import { SCULPT_VIEWS, useCreator2Sculpt } from "@/ui/useCreator2Sculpt";
import type { ControllerHintItem } from "@/ui/controllerIcons";
import {
  ConfigBreadcrumbHeader,
  ConfigControllerBar,
  ConfigMenuBar,
  ConfigPreviewBooth,
  ConfigScreenShell,
  type ConfigBoothLayout,
} from "@/ui/configuration-menus";

const emit = defineEmits<{ back: [] }>();

type ScreenId = "roster" | "options" | "appearance" | "appearanceDetail" | "sculpt" | "profile";

interface DetailRow {
  key: string;
  label: string;
  display: string;
  swatch?: string | null;
  step?: (delta: -1 | 1, held?: boolean) => void;
  picker?: () => void;
  action?: () => void;
  /** Opens a submenu. */
  enter?: () => void;
  /** Drawn as a -100 to +100 slider. */
  slider?: UnifiedSliderKey;
}

/** What the APPEARANCE hub needs of a category, in either layout. */
interface HubCategory {
  id: string;
  label: string;
  camera: string;
  gapBefore?: boolean;
}

interface PickerTab {
  id: string;
  label: string;
}

interface PickerOption {
  id: string;
  label: string;
  tabId: string;
  selected: boolean;
  thumb?: string | null;
  colour?: string | null;
  apply: () => void;
}

interface PickerModalState {
  title: string;
  tabs: PickerTab[];
  activeTab: string;
  items: PickerOption[];
  isColour: boolean;
  hasThumbs: boolean;
  customColor?: string | null;
  onCustomColor?: (hex: string) => void;
  query: string;
}

const VIEWS: ReadonlyArray<{ id: Creator2ViewId; label: string }> = [
  { id: "tex", label: "TEXTURED" },
  { id: "texlit", label: "LIT" },
  { id: "wire", label: "WIRE" },
  { id: "clay", label: "CLAY" },
  { id: "claylit", label: "CLAY LIT" },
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

const SKIN_NAMES: Record<string, string> = {
  "#f3c9a8": "Fair",
  "#dfa984": "Light",
  "#c4846d": "Medium",
  "#a96a4a": "Tan",
  "#86502f": "Bronze",
  "#62371f": "Deep Brown",
  "#40241a": "Dark",
};

const EYE_NAMES: Record<string, string> = {
  "#3b78c8": "Blue",
  "#73bdf0": "Ice Blue",
  "#4a8c50": "Green",
  "#8e763e": "Hazel",
  "#b88030": "Amber",
  "#6c4223": "Brown",
  "#382214": "Dark Brown",
  "#8a95a0": "Gray",
  "#c63232": "Crimson",
  "#e6ecee": "Pale",
};

const HAIR_NAMES: Record<string, string> = {
  "#17130f": "Jet Black",
  "#4a2f1d": "Dark Brown",
  "#7a4a24": "Chestnut",
  "#b98a45": "Dirty Blonde",
  "#e3c97a": "Blonde",
  "#a33a17": "Auburn",
  "#9a9a9a": "Silver",
  "#ececec": "White",
  "#b01522": "Crimson",
  "#2b58c8": "Cobalt",
  "#d8489a": "Magenta",
};

const SWATCH_NAMES: Record<string, string> = {
  "#1a1a1c": "Black",
  "#f2f2f2": "White",
  "#7d8287": "Silver",
  "#b01522": "Red",
  "#e2611c": "Orange",
  "#e8b91f": "Gold",
  "#27843b": "Green",
  "#1f51b5": "Royal Blue",
  "#5c2d91": "Purple",
  "#d8489a": "Pink",
  "#5b3a20": "Brown",
};

const STORAGE_PREFIX = "vpg.creator2.";
const store = {
  set(key: string, value: unknown): boolean {
    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
};

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// ------------------------------------------------------------------ refs & state

const stageCanvas = ref<HTMLCanvasElement | null>(null);
const rosterSearchInput = ref<HTMLInputElement | null>(null);
const rosterListEl = ref<HTMLDivElement | null>(null);
const detailScrollEl = ref<HTMLDivElement | null>(null);
const pickerGridEl = ref<HTMLDivElement | null>(null);
const profileNameInput = ref<HTMLInputElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const kitsLoaded = ref(0);
const ignoreHover = ref(false);
const pickerCursor = ref(0);

const dataStore = new Creator2DataStore();
const stage = shallowRef<Creator2Stage | null>(null);
const catalog = shallowRef<Creator2Catalog | null>(null);
const unifiedManifest = shallowRef<UnifiedManifest | null>(null);
const partsCatalog = shallowRef<Creator2PartsCatalogFile | null>(null);
const partsById = computed(() => (partsCatalog.value ? indexCreator2Parts(partsCatalog.value) : new Map<string, Creator2PartItem>()));
const deduplicatedRoster = computed<DeduplicatedRosterWrestler[]>(() =>
  catalog.value ? deduplicateRoster(catalog.value) : [],
);

const stageReady = ref(false);
const loadingParts = ref(true);
const loadingLabel = ref("LOADING HD CHARACTER CREATOR 2…");
const bootError = ref<string | null>(null);
const toastMessage = ref("");
const toastError = ref(false);
let toastTimer = 0;

const screen = ref<ScreenId>("roster");
const activeCategory = shallowRef<HubCategory | null>(null);
/** Submenus open inside the category, and the row to go back to in each menu above. */
const menuPath = ref<string[]>([]);
const menuCursors: number[] = [];
const picker = ref<PickerModalState | null>(null);
const typing = ref(false);
const exporting = ref(false);
const camMode = ref<Creator2CamMode>("body");
const view = ref<Creator2ViewId>("tex");
const stats = ref<Creator2StageStats | null>(null);

const rosterSearch = ref("");
const calibrating = ref(false);
const calibrationEntries = computed(() => unifiedManifest.value?.calibrationRoster ?? []);
const slidersOnly = ref(false);
const canCompare = computed(() => calibrationEntries.value.length > 0 && calibrationEntries.value.every((e) => e.reconstruction));
watch([stage, calibrating, screen], ([current, calibration, page]) => {
  current?.setComparison(calibration && page === "roster");
}, { flush: "sync" });
const rosterCursor = ref(1);
const rosterFocusBack = ref(false);
const optionsCursor = ref(0);
const optionsFocusBack = ref(false);
const appearanceFocus = ref<AppearanceFocus>({ zone: "left", index: 0 });
const detailCursor = ref(0);
const detailFocusBack = ref(false);
const profileCursor = ref(0);
const profileFocusBack = ref(false);
const sculptFocusBack = ref(false);

const state = reactive<Creator2State>(newState());
const savedList = shallowRef<SavedCreator2[]>([]);
/** The saved wrestler being edited (game or browser), or null for one that has not been saved. */
const activeSaved = ref<SavedCreator2Ref | null>(null);
const canDeleteActiveSaved = computed(
  () => Boolean(activeSaved.value && (activeSaved.value.source === "browser" || gameSavesAvailable.value)),
);
type ProfileRowId = "name" | "height" | "width" | "destination" | "save" | "open" | "randomize" | "picture" | "export" | "delete";
const profileRowIds = computed<ProfileRowId[]>(() => [
  "name",
  "height",
  ...(!state.unified ? (["width"] as const) : []),
  ...(gameSavesAvailable.value ? (["destination"] as const) : []),
  "save",
  "open",
  "randomize",
  "picture",
  "export",
  ...(canDeleteActiveSaved.value ? (["delete"] as const) : []),
]);
const currentProfileRowId = computed<ProfileRowId>(() => profileRowIds.value[profileCursor.value] ?? "name");
watch(profileRowIds, (rows) => {
  if (profileCursor.value >= rows.length) profileCursor.value = Math.max(0, rows.length - 1);
});
function focusProfileRow(id: ProfileRowId): void {
  profileFocusBack.value = false;
  const idx = profileRowIds.value.indexOf(id);
  if (idx >= 0) profileCursor.value = idx;
}
function toggleSaveDestination(): void {
  setSaveDestination(effectiveSaveDestination.value === "game" ? "browser" : "game");
  playMenuCue("toggle");
}
/** A question over the screen. The last option is always the safe way out. */
interface Choice {
  title: string;
  message: string;
  options: { label: string; run?: () => void }[];
}
const choice = shallowRef<Choice | null>(null);
const choiceCursor = ref(0);
let disposed = false;

function flash(msg: string, err = false): void {
  toastMessage.value = msg;
  toastError.value = err;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastMessage.value = "";
  }, err ? 4000 : 2600);
}

// ------------------------------------------------------------------ layout & headers

const leftCategories = computed<readonly HubCategory[]>(() =>
  state.unified ? UNIFIED_LEFT_CATEGORIES : APPEARANCE_LEFT_CATEGORIES,
);
const rightCategories = computed<readonly HubCategory[]>(() =>
  state.unified ? UNIFIED_RIGHT_CATEGORIES : APPEARANCE_RIGHT_CATEGORIES,
);
/** The open category and its open submenus; empty for SvR wrestlers. */
const openMenus = computed(() =>
  state.unified && activeCategory.value ? resolveMenuPath(activeCategory.value.id, menuPath.value) : [],
);

const boothLayout = computed<ConfigBoothLayout>(() => {
  if (screen.value === "roster" || screen.value === "options") return "split-right";
  if (screen.value === "appearance") return "framed-center";
  return "framed-rail";
});

const boothCenterX = computed(() => {
  if (screen.value === "appearance") return 500;
  if (screen.value === "roster" || screen.value === "options") return 480;
  return 340;
});

const topBreadcrumb = computed(() =>
  screen.value === "roster" ? "HD CHARACTER CREATOR 2" : "HD CHARACTER OPTIONS",
);

const secondBreadcrumb = computed(() => {
  switch (screen.value) {
    case "roster":
      return calibrating.value ? "CALIBRATION" : "SELECT WRESTLER";
    case "options":
      return "";
    case "appearance":
    case "appearanceDetail":
    case "sculpt":
      return "APPEARANCE";
    case "profile":
      return "PROFILE";
  }
});

const thirdBreadcrumb = computed(() => {
  if (screen.value === "sculpt") return `${sculpt.title.toUpperCase()} SCULPT`;
  if (screen.value !== "appearanceDetail") return "";
  const u = state.unified;
  return u ? openMenus.value.map((m) => menuLabel(m, u.sex)).join(" / ") : activeCategory.value?.label ?? "";
});

const isBackFocused = computed(() => {
  if (screen.value === "roster") return rosterFocusBack.value;
  if (screen.value === "options") return optionsFocusBack.value;
  if (screen.value === "appearance") return appearanceFocus.value.zone === "back";
  if (screen.value === "appearanceDetail") return detailFocusBack.value;
  if (screen.value === "sculpt") return sculptFocusBack.value;
  return profileFocusBack.value;
});

const controllerHints = computed<ControllerHintItem[]>(() => {
  if (picker.value) {
    const hints: ControllerHintItem[] = [
      { icons: ["dPad"], label: "MOVE" },
      { icons: ["a"], label: "SELECT" },
      { icons: ["b"], label: "CLOSE" },
    ];
    if (picker.value.tabs.length > 1) hints.unshift({ icons: ["l", "r"], label: "TABS" });
    return hints;
  }
  if (screen.value === "sculpt") {
    return [
      { icons: ["dPad"], label: "MOVE / ADJUST" },
      { icons: ["a"], label: "SELECT / RESET TO 0" },
      { icons: ["b"], label: "BACK" },
      { icons: ["z"], label: "VIEW" },
      { icons: ["l", "r"], label: "REGION" },
      { icons: ["c"], label: "ORBIT / ZOOM" },
    ];
  }
  if (screen.value === "appearanceDetail" && !detailFocusBack.value && detailRows.value[detailCursor.value]?.slider) {
    return [
      { icons: ["dPad"], label: "MOVE / ADJUST" },
      { icons: ["a"], label: "RESET TO 0" },
      { icons: ["b"], label: "BACK" },
      { icons: ["z"], label: "CAM" },
      { icons: ["l", "r"], label: "VIEW" },
      { icons: ["c"], label: "ORBIT / ZOOM" },
    ];
  }
  return [
    { icons: ["dPad"], label: "MOVE" },
    { icons: ["a"], label: "SELECT" },
    { icons: ["b"], label: "BACK" },
    { icons: ["z"], label: "CAM" },
    { icons: ["l", "r"], label: "VIEW" },
    { icons: ["c"], label: "ORBIT / ZOOM" },
  ];
});

const billingText = computed(() => {
  const cat = catalog.value;
  if (!cat) return "";
  if (state.unified) {
    const wrestler = rosterById(cat, state.body.src);
    if (wrestler) return `${wrestler.name.toUpperCase()} (${wrestler.year}) · UNIFIED`;
    const standalone = unifiedManifest.value?.rosterPresets?.find((p) => p.id === state.body.src);
    if (standalone) return `${standalone.label.toUpperCase()} · UNIFIED`;
    return `UNIFIED BASE (${state.unified.sex.toUpperCase()})`;
  }
  const bodyLabel = isKit(state.body.src)
    ? `CUSTOM (${state.body.src === "10" ? "2010" : "2009"} KIT)`
    : isMascot(state.body.src)
      ? MASCOT_SUIT_DEFS.find((m) => m.id === state.body.src)?.label.toUpperCase() ?? "MASCOT SUIT"
      : (() => {
          const r = rosterById(cat, state.body.src);
          return r ? `${r.name.toUpperCase()} (${r.year})` : state.body.src;
        })();
  const headLabel = isKit(state.head.src)
    ? `CUSTOM (${state.head.src === "10" ? "2010" : "2009"})`
    : rosterById(cat, state.head.src)?.name.toUpperCase() ?? state.head.src;
  return state.body.src === state.head.src ? bodyLabel : `HEAD: ${headLabel} · BODY: ${bodyLabel}`;
});

// ------------------------------------------------------------------ roster menu (deduplicated!)

interface RosterMenuItem {
  key: string;
  kind: "create" | "unified" | "saved" | "unfinished" | "roster" | "switchRoster" | "fit";
  fit?: CalibrationEntry;
  label: string;
  badge?: string;
  badgeTone?: "new" | "edited";
  sex?: UnifiedSex;
  slot?: number;
  wrestlerId?: string;
  saved?: SavedCreator2;
  roster?: WrestlerChoice;
}

const UNIFIED_BASES: ReadonlyArray<{ sex: UnifiedSex; name: string }> = [
  { sex: "male", name: "Unified Base (Male)" },
  { sex: "female", name: "Unified Base (Female)" },
];

/** `?legacy=1` keeps every roster wrestler on their original SvR model. */
const legacyRoster = hasLegacyQuery();
/** Ids of the roster wrestlers that open as a unified preset. */
const unifiedPresetIds = computed(() => new Set(legacyRoster ? [] : unifiedManifest.value?.rosterPresets?.map((p) => p.id)));

// Standalone unified wrestlers have no SvR year, neck joint or piece files.
// Merge them only in Select Wrestler, never in legacy part or shape pickers.
type WrestlerChoice = { key: string; name: string; primary: { id: string; name: string } };
const wrestlerChoices = computed<WrestlerChoice[]>(() => {
  const presets = unifiedManifest.value?.rosterPresets;
  if (!presets || legacyRoster || !catalog.value) return deduplicatedRoster.value;
  const known = new Set(catalog.value.roster.map((r) => r.id));
  const extra = presets.filter((p) => !known.has(p.id)).map(({ id, label: name }) => ({
    key: name.trim().toLowerCase(), name, primary: { id, name },
  }));
  return [...deduplicatedRoster.value, ...extra].sort((a, b) => a.name.localeCompare(b.name));
});

const rosterMenuItems = computed<RosterMenuItem[]>(() => {
  const q = rosterSearch.value.trim().toLowerCase();
  if (calibrating.value) {
    const entries = calibrationEntries.value.filter((e) => e.label.toLowerCase().includes(q));
    return [
      { key: "all", kind: "switchRoster", label: "ALL WRESTLERS" },
      ...entries.map((fit) => ({
        key: `fit:${fit.id}`, kind: "fit" as const, label: fit.label.toUpperCase(), fit, wrestlerId: fit.id,
        badge: slidersOnly.value ? fit.reconstruction?.split.toUpperCase() : fit.source === "high-poly" ? "HIGH POLY" : "ROSTER FIT",
        badgeTone: (slidersOnly.value ? fit.reconstruction?.split === "holdout" : fit.source === "high-poly") ? "new" as const : "edited" as const,
      })),
    ];
  }
  const out: RosterMenuItem[] = [
    { key: "__create__", kind: "create", label: "+ NEW WRESTLER", badge: "NEW", badgeTone: "new" },
  ];
  if (unifiedManifest.value) {
    for (const { sex, name } of UNIFIED_BASES) {
      if (q && !name.toLowerCase().includes(q)) continue;
      out.push({ key: `unified:${sex}`, kind: "unified", label: name.toUpperCase(), badge: "BASE", badgeTone: "new", sex });
    }
    if (calibrationEntries.value.length && !legacyRoster && "calibration".includes(q)) {
      out.push({ key: "calibration", kind: "switchRoster", label: "CALIBRATION", badge: `${calibrationEntries.value.length} FITS` });
    }
  }
  const open = unfinished.value;
  if (open && (!q || open.state.name.toLowerCase().includes(q))) {
    out.splice(1, 0, { key: "unfinished", kind: "unfinished", label: open.state.name.toUpperCase(), badge: "UNFINISHED", badgeTone: "edited" });
  }
  savedList.value.forEach((entry) => {
    if (q && !entry.name.toLowerCase().includes(q)) return;
    out.push({
      key: `saved:${entry.source}:${entry.id}`,
      kind: "saved",
      label: entry.name.toUpperCase(),
      badge: !entry.state ? "CAN'T OPEN" : entry.source === "game" ? "GAME" : "SAVED",
      badgeTone: entry.state ? "new" : "edited",
      saved: entry,
    });
  });
  let slot = 1;
  for (const w of wrestlerChoices.value) {
    if (q && !w.name.toLowerCase().includes(q)) continue;
    out.push({
      key: `roster:${w.key}`,
      kind: "roster",
      label: w.name.toUpperCase(),
      ...(unifiedPresetIds.value.has(w.primary.id) ? { badge: "UNIFIED", badgeTone: "new" as const } : {}),
      slot: slot++,
      wrestlerId: w.primary.id,
      roster: w,
    });
  }
  return out;
});

const optionMenuItems: ReadonlyArray<{ id: "appearance" | "profile"; label: string }> = [
  { id: "appearance", label: "APPEARANCE" },
  { id: "profile", label: "PROFILE & EXPORT" },
];

// ------------------------------------------------------------------ state helpers & stage sync

function snapshotState(): Creator2State {
  return clonePlain({
    name: state.name,
    body: state.body,
    head: state.head,
    skin: state.skin,
    eyeColor: state.eyeColor,
    hairColor: state.hairColor,
    inkOver: state.inkOver,
    acc: state.acc,
    height: state.height,
    bulk: state.bulk,
    bodyMorph: state.bodyMorph,
    headMorph: state.headMorph,
    unified: state.unified,
  });
}

function applyStateObject(src: Creator2State): void {
  loadingWrestler = null;
  queriedRow = null;
  untouched = null;
  const copy = clonePlain(src);
  state.name = copy.name;
  state.body = copy.body;
  state.head = copy.head;
  state.skin = copy.skin;
  state.eyeColor = copy.eyeColor ?? null;
  state.hairColor = copy.hairColor;
  state.inkOver = copy.inkOver;
  state.acc = copy.acc;
  state.height = copy.height;
  state.bulk = copy.bulk;
  state.bodyMorph = copy.bodyMorph ?? defaultBodyMorph();
  state.headMorph = copy.headMorph ?? defaultHeadMorph();
  state.unified = copy.unified ?? null;
}

function persistCurrent(): void {
  const snap = snapshotState();
  store.set("current", snap);
  parkUnfinished(snap);
}

/** Edits that were never saved, offered in the roster after a reload or after looking at someone else. */
interface Unfinished {
  /** The saved wrestler being edited, or null. */
  id: string | null;
  source?: Creator2SaveSource | null;
  state: Creator2State;
}
const unfinished = shallowRef<Unfinished | null>(null);
/** What is on screen as it was loaded; null until the first build after loading. */
let untouched: string | null = null;
/** The parked copy belongs to what is on screen. */
let parked = false;

function writeUnfinished(next: Unfinished | null): void {
  unfinished.value = next;
  try {
    if (next) localStorage.setItem(UNFINISHED_CREATOR2_KEY, JSON.stringify(next));
    else localStorage.removeItem(UNFINISHED_CREATOR2_KEY);
  } catch {
    // Recovery is a convenience; editing goes on without it
  }
}

/** Keep edited work aside. Only looking at a wrestler, or switching Ring and Entrance, is not an edit. */
function parkUnfinished(snap: Creator2State): void {
  const content = JSON.stringify(snap.unified ? { ...snap, unified: { ...snap.unified, previewEntrance: false } } : snap);
  if (untouched === null) {
    untouched = content;
    parked = false;
  } else if (content !== untouched) {
    writeUnfinished({
      id: activeSaved.value?.id ?? null,
      source: activeSaved.value?.source ?? null,
      state: snap,
    });
    parked = true;
  } else if (parked) {
    writeUnfinished(null);
    parked = false;
  }
}

function readUnfinished(): void {
  if (!catalog.value) return;
  try {
    const raw = JSON.parse(localStorage.getItem(UNFINISHED_CREATOR2_KEY) ?? "null") as Partial<Unfinished> | null;
    const open = raw && validateState(raw.state, catalog.value, unifiedManifest.value);
    const source = raw?.source === "game" || raw?.source === "browser" ? raw.source : null;
    unfinished.value = open ? { id: typeof raw.id === "string" ? raw.id : null, source, state: open } : null;
  } catch {
    unfinished.value = null;
  }
}

function showUnfinished(work: Unfinished): void {
  const src: Creator2SaveSource = work.source ?? "browser";
  const found = work.id ? savedList.value.find((e) => e.id === work.id && e.source === src) : undefined;
  activeSaved.value = found ? { id: found.id, source: found.source } : null;
  applyStateObject(work.state);
  void rebuild(true);
}

async function rebuild(frameAfter = false): Promise<void> {
  if (!stage.value || !catalog.value || disposed) return;
  loadingParts.value = true;
  loadingLabel.value = "ASSEMBLING VPG RIG 2.0…";
  persistCurrent();
  try {
    const built = await stage.value.build(snapshotState());
    if (built && !disposed) {
      if (frameAfter) stage.value.frame();
      stats.value = stage.value.getStats();
      if (stage.value.warnings.length) flash(stage.value.warnings[0].toUpperCase(), true);
    }
  } catch (err) {
    if (!disposed) flash(err instanceof Error ? err.message : String(err), true);
  } finally {
    if (!disposed) loadingParts.value = false;
  }
}

function setCamMode(mode: Creator2CamMode): void {
  camMode.value = mode;
  if (stage.value) {
    stage.value.camMode = mode;
    stage.value.frame();
  }
}

function setView(v: Creator2ViewId): void {
  view.value = v;
  if (stage.value) {
    stage.value.view = v;
    stage.value.applyView();
  }
}

// ------------------------------------------------------------------ roster & options navigation

let previewTimer = 0;

/** The wrestler whose preset is being fetched. Showing anything else in the meantime calls it off. */
let loadingWrestler: WrestlerChoice | null = null;
/** Key of the roster row the address opened, while it is on screen: selecting the row must not reset it. */
let queriedRow: string | null = null;

/** Set up a roster wrestler, as a unified preset where one is installed. False if something else was shown first. */
async function loadRosterWrestlerState(w: WrestlerChoice): Promise<boolean> {
  const { id } = w.primary;
  activeSaved.value = null;
  // Unified wrestlers keep these too, to show where the unified assets are not installed
  const original: Creator2State = {
    ...newState(),
    name: w.name,
    body: { src: id, layers: {} },
    head: { src: id, hair: "orig", special: "", layers: {} },
  };
  const manifest = unifiedManifest.value;
  if (!manifest || !unifiedPresetIds.value.has(id)) {
    applyStateObject(original);
    return true;
  }
  loadingWrestler = w;
  loadingParts.value = true;
  let dressed: Creator2State | null = null;
  let problem = "";
  try {
    const preset = await dataStore.unified.loadRosterPreset(id);
    if (preset) dressed = { ...original, ...unifiedStateFromPreset(preset, manifest) };
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }
  if (disposed || loadingWrestler !== w) return false;
  if (problem) flash(problem.toUpperCase(), true);
  // A missing standalone preset must never request nonexistent legacy pieces.
  const fallback = catalog.value && rosterById(catalog.value, id) ? original : newState();
  applyStateObject(dressed ?? fallback);
  return true;
}

async function showRosterWrestler(w: WrestlerChoice): Promise<void> {
  if (await loadRosterWrestlerState(w)) await rebuild(true);
}

function loadUnifiedBase(sex: UnifiedSex): void {
  activeSaved.value = null;
  const name = UNIFIED_BASES.find((b) => b.sex === sex)!.name;
  const u = newUnifiedBase(sex, unifiedManifest.value);
  applyStateObject({ ...newState(), name, unified: u });
}

function loadCalibrationFit(fit: CalibrationEntry): void {
  activeSaved.value = null;
  const unified = calibrationState(fit, unifiedManifest.value!, slidersOnly.value);
  applyStateObject({
    ...newState(), name: fit.label, unified,
    body: { src: fit.id, layers: {} },
    head: { src: fit.id, hair: "orig", special: "", layers: {} },
  });
}

function compareFit(only: boolean): void {
  if (slidersOnly.value === only) return;
  const fit = calibrationEntries.value.find((e) => e.id === state.body.src);
  if (!fit) return;
  window.clearTimeout(previewTimer);
  slidersOnly.value = only;
  loadCalibrationFit(fit);
  playMenuCue("toggle");
  void rebuild(true);
}

function switchRoster(): void {
  window.clearTimeout(previewTimer);
  rosterSearch.value = "";
  calibrating.value = !calibrating.value;
  slidersOnly.value = false;
  rosterFocusBack.value = false;
  ignoreHover.value = true;
  if (calibrating.value) {
    rosterCursor.value = 1;
    loadCalibrationFit(calibrationEntries.value[0]);
    void rebuild(true);
  } else {
    const row = rosterMenuItems.value.findIndex((item) => item.wrestlerId === state.body.src);
    rosterCursor.value = Math.max(0, row);
    const w = rosterMenuItems.value[row]?.roster;
    if (w) void showRosterWrestler(w);
  }
  scrollActiveRosterIntoView();
}

watch(rosterSearch, () => {
  if (!calibrating.value || screen.value !== "roster") return;
  // Filtering can remove the selected row while the keyboard still targets it.
  window.clearTimeout(previewTimer);
  const shown = rosterMenuItems.value.findIndex((item) => item.fit?.id === state.body.src);
  rosterCursor.value = shown >= 0 ? shown : Math.min(1, rosterMenuItems.value.length - 1);
  if (shown < 0 && rosterCursor.value > 0) hoverRoster(rosterCursor.value, false);
  scrollActiveRosterIntoView();
});

function hoverRoster(idx: number, fromMouse = true): void {
  if (fromMouse && ignoreHover.value) return;
  rosterFocusBack.value = false;
  rosterCursor.value = idx;
  const item = rosterMenuItems.value[idx];
  if (!item) return;
  window.clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => {
    if (disposed || screen.value !== "roster") return;
    if (item.key === queriedRow) return;
    if (item.fit) {
      loadCalibrationFit(item.fit);
      void rebuild(true);
    } else if (item.kind === "unified" && item.sex) {
      loadUnifiedBase(item.sex);
      void rebuild(true);
    } else if (item.kind === "roster" && item.roster) {
      const { id } = item.roster.primary;
      const shown = !loadingWrestler && !activeSaved.value && state.body.src === id && state.head.src === id;
      if (!shown) void showRosterWrestler(item.roster);
    } else if (item.kind === "unfinished" && unfinished.value) {
      showUnfinished(unfinished.value);
    } else if (item.saved?.state) {
      activeSaved.value = { id: item.saved.id, source: item.saved.source };
      applyStateObject(item.saved.state);
      void rebuild(true);
    }
  }, 110);
}

function activateRoster(idx: number): void {
  window.clearTimeout(previewTimer);
  const item = rosterMenuItems.value[idx];
  if (!item) return;
  rosterFocusBack.value = false;
  rosterCursor.value = idx;
  if (item.kind === "switchRoster") {
    playMenuCue("toggle");
    return switchRoster();
  }
  if (item.saved && !item.saved.state) return askAboutUnreadable(item.saved);
  if (item.kind === "unfinished") return askAboutUnfinished();
  if (item.key === queriedRow) {
    queriedRow = null;
  } else if (item.fit) {
    loadCalibrationFit(item.fit);
    void rebuild(true);
  } else if (item.kind === "create") {
    activeSaved.value = null;
    applyStateObject(newState());
    void rebuild(true);
  } else if (item.kind === "unified" && item.sex) {
    loadUnifiedBase(item.sex);
    void rebuild(true);
  } else if (item.saved?.state) {
    activeSaved.value = { id: item.saved.id, source: item.saved.source };
    applyStateObject(item.saved.state);
    void rebuild(true);
  } else if (item.kind === "roster" && item.roster) {
    void showRosterWrestler(item.roster);
  }
  openOptions();
}

function openOptions(): void {
  playMenuCue("confirm");
  optionsCursor.value = 0;
  optionsFocusBack.value = false;
  screen.value = "options";
  setCamMode("body");
}

function activateOption(idx: number): void {
  const item = optionMenuItems[idx];
  if (!item) return;
  playMenuCue("confirm");
  if (item.id === "appearance") {
    appearanceFocus.value = { zone: "left", index: 0 };
    screen.value = "appearance";
    setCamMode("body");
  } else if (item.id === "profile") {
    profileCursor.value = 0;
    profileFocusBack.value = false;
    screen.value = "profile";
    setCamMode("body");
  }
}

function openAppearanceCategory(cat: HubCategory): void {
  activeCategory.value = cat;
  menuPath.value = [];
  menuCursors.length = 0;
  detailCursor.value = 0;
  detailFocusBack.value = false;
  screen.value = "appearanceDetail";
  setCamMode(cat.camera === "head" || cat.camera === "face" ? "face" : "body");
  playMenuCue("confirm");
}

function openSubmenu(id: string): void {
  menuCursors.push(detailCursor.value);
  menuPath.value = [...menuPath.value, id];
  detailCursor.value = 0;
  detailFocusBack.value = false;
  playMenuCue("confirm");
}

function hoverDetail(idx: number): void {
  if (ignoreHover.value) return;
  detailFocusBack.value = false;
  detailCursor.value = idx;
}

function handleBackAction(): void {
  if (picker.value) {
    closePicker();
    return;
  }
  if (screen.value === "sculpt") {
    sculptFocusBack.value = false;
    sculpt.back();
    return;
  }
  playMenuCue("back");
  if (screen.value === "appearanceDetail" && menuPath.value.length) {
    menuPath.value = menuPath.value.slice(0, -1);
    detailCursor.value = menuCursors.pop() ?? 0;
    detailFocusBack.value = false;
  } else if (screen.value === "appearanceDetail") {
    screen.value = "appearance";
    setCamMode("body");
  } else if (screen.value === "appearance" || screen.value === "profile") {
    screen.value = "options";
    setCamMode("body");
  } else if (screen.value === "options") {
    screen.value = "roster";
    setCamMode("body");
  } else if (calibrating.value) {
    switchRoster();
  } else {
    exitCreator();
  }
}

function exitCreator(): void {
  emit("back");
}

// ------------------------------------------------------------------ kit transition & part mutations

function thumbOf(key: string | undefined): string | null {
  void kitsLoaded.value;
  if (!key) return null;
  const webp = dataStore.thumbDataUrl(key) ?? (key.endsWith("_mm_H") ? dataStore.thumbDataUrl(key.slice(0, -5)) : null);
  if (webp) return webp;
  const kit: Creator2KitId | null = key.startsWith("10_") ? "10" : key.startsWith("09_") ? "09" : null;
  if (kit) {
    const rest = key.slice(3);
    const direct = dataStore.textureDataUrl(kit, rest);
    if (direct) return direct;
    const map = dataStore.tex[kit];
    if (map) {
      const prefix = `${rest}_`;
      const hit = Object.keys(map).find((k) => k.startsWith(prefix));
      if (hit) return dataStore.textureDataUrl(kit, hit);
    }
  }
  return null;
}

function partLabel(partId: string, fallback: string): string {
  return partsById.value.get(partId)?.label ?? fallback;
}

function isPartHidden(partId: string): boolean {
  return partsById.value.get(partId)?.hidden === true;
}

function partFolder(partId: string, fallback: string): string {
  return partsById.value.get(partId)?.subcategory ?? fallback;
}

function ensureBodyOnKit(kit: Creator2KitId): void {
  if (state.body.src === kit) return;
  const prevSrc = state.body.src;
  const prevRoster = catalog.value && !isKit(prevSrc) ? rosterById(catalog.value, prevSrc) : undefined;
  state.body = customBody(kit);
  if (prevRoster) {
    if (!state.bodyMorph.shapeSrc) {
      state.bodyMorph.preset = `roster:${prevRoster.id}`;
      state.bodyMorph.shapeSrc = prevRoster.id;
      state.bodyMorph.shapeAmount = 1;
    }
    if (prevRoster.female && state.bodyMorph.feminine < 0.5) {
      state.bodyMorph.feminine = 0.85;
      state.body.size = "ms";
    }
  }
}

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

function applyBodyPreset(presetId: string): void {
  const next = bodyMorphFromPreset(presetId);
  state.bodyMorph = next;
  const def = BODY_PRESETS.find((p) => p.id === presetId);
  if (def?.baseSize && isKit(state.body.src) && catalog.value) {
    const kit = catalog.value.kits[state.body.src];
    const targetSize = def.baseSize in kit.skin ? def.baseSize : "mm";
    if (state.body.size !== targetSize) {
      state.body.size = targetSize;
      void rebuild(false);
      return;
    }
  }
  stage.value?.fitRig(snapshotState());
  stats.value = stage.value?.getStats() ?? stats.value;
  persistCurrent();
}

function applyBodyRosterShape(rosterId: string): void {
  const next = defaultBodyMorph();
  next.preset = `roster:${rosterId}`;
  next.shapeSrc = rosterId;
  next.shapeAmount = 1;
  const targetRoster = catalog.value ? rosterById(catalog.value, rosterId) : undefined;
  const curRoster = catalog.value && !isKit(state.body.src) ? rosterById(catalog.value, state.body.src) : undefined;
  if (targetRoster?.female && !curRoster?.female) next.feminine = 0.75;
  state.bodyMorph = next;
  void rebuild(false);
}

function applyHeadPreset(presetId: string): void {
  state.headMorph = headMorphFromPreset(presetId);
  stage.value?.fitRig(snapshotState());
  persistCurrent();
}

function applyHeadRosterShape(rosterId: string): void {
  const next = defaultHeadMorph();
  next.preset = `roster:${rosterId}`;
  next.shapeSrc = rosterId;
  next.shapeAmount = 1;
  state.headMorph = next;
  void rebuild(false);
}

function onBodyMorphInput(key: NumericBodyMorphKey, val: number): void {
  state.bodyMorph[key] = val;
  if (key !== "shapeAmount") state.bodyMorph.preset = "custom";
  stage.value?.fitRig(snapshotState());
  stats.value = stage.value?.getStats() ?? stats.value;
  persistCurrent();
}

function onHeadMorphInput(key: NumericHeadMorphKey, val: number): void {
  state.headMorph[key] = val;
  if (key !== "shapeAmount") state.headMorph.preset = "custom";
  stage.value?.fitRig(snapshotState());
  persistCurrent();
}

function onProportionInput(field: "height" | "bulk", val: number): void {
  state[field] = val;
  stage.value?.fitRig(snapshotState());
  persistCurrent();
}

function nudgeProportion(field: "height" | "bulk", delta: number): void {
  if (state.unified) {
    if (field === "height") stepSlider("height", delta * 100);
    return;
  }
  const next = Math.round(Math.min(1.2, Math.max(0.8, state[field] + delta)) * 100) / 100;
  onProportionInput(field, next);
  stage.value?.frame();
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

function resetHeadMorph(): void {
  state.headMorph = defaultHeadMorph();
  stage.value?.fitRig(snapshotState());
  persistCurrent();
  playMenuCue("toggle");
}

function setSkin(color: string | null): void {
  state.skin = color;
  void rebuild(false);
}

function setEyeColor(color: string | null): void {
  state.eyeColor = color;
  void rebuild(false);
}

function setHairColor(color: string): void {
  state.hairColor = color;
  void rebuild(false);
}

function setLayerPick(scope: "head" | "body", kit: Creator2KitId, key: string, optionId: string): void {
  if (!optionId) {
    delete layerMapOf(state, key)[key];
    void rebuild(false);
    return;
  }
  if (scope === "head") ensureHeadOnKit(kit);
  else ensureBodyOnKit(kit);
  const map = layerMapOf(state, key);
  map[key] = { id: optionId, color: map[key]?.color ?? null };
  void rebuild(false);
}

function setLayerColor(key: string, color: string | null): void {
  const map = layerMapOf(state, key);
  if (!map[key]) return;
  map[key] = { ...map[key], color };
  void rebuild(false);
}

function setAccessoryColor(index: number, color: string | null): void {
  if (!state.acc[index]) return;
  state.acc[index].color = color;
  void rebuild(false);
}

function removeAccessory(index: number): void {
  state.acc.splice(index, 1);
  void rebuild(false);
}

function toggleAccessory(kit: Creator2KitId, id: string): void {
  const idx = state.acc.findIndex((a) => a.kit === kit && a.id === id);
  if (idx < 0) state.acc.push({ kit, id, color: null });
  else state.acc.splice(idx, 1);
  void rebuild(false);
}

// ------------------------------------------------------------------ quick picker builders

const filteredPickerItems = computed(() => {
  const p = picker.value;
  if (!p) return [];
  const q = p.query.trim().toLowerCase();
  return p.items.filter((item) => {
    const tabOk = p.activeTab === "*" || item.tabId === p.activeTab || item.tabId === "__always__";
    if (!tabOk) return false;
    if (!q) return true;
    return item.label.toLowerCase().includes(q);
  });
});

function selectPickerTab(tabId: string): void {
  if (!picker.value) return;
  picker.value.activeTab = tabId;
  const selIdx = filteredPickerItems.value.findIndex((i) => i.selected);
  pickerCursor.value = selIdx >= 0 ? selIdx : 0;
  playMenuCue("select");
}

watch(
  () => picker.value,
  (p) => {
    if (!p) return;
    const selIdx = filteredPickerItems.value.findIndex((i) => i.selected);
    pickerCursor.value = selIdx >= 0 ? selIdx : 0;
    void nextTick(() => {
      pickerGridEl.value?.querySelector(".picker-cell--active")?.scrollIntoView({ block: "nearest" });
    });
  },
);

watch(pickerCursor, () => {
  void nextTick(() => {
    pickerGridEl.value?.querySelector(".picker-cell--active")?.scrollIntoView({ block: "nearest" });
  });
});

function choosePickerItem(item: PickerOption): void {
  item.apply();
  playMenuCue("confirm");
  if (picker.value) {
    // Keep colour pickers & multi-toggle accessory pickers responsive by closing on single-select
    picker.value = null;
  }
}

function chooseCustomColor(hex: string): void {
  picker.value?.onCustomColor?.(hex);
  playMenuCue("confirm");
  picker.value = null;
}

function closePicker(): void {
  picker.value = null;
  typing.value = false;
  playMenuCue("back");
}

function openColourPicker(
  title: string,
  swatches: readonly string[],
  names: Record<string, string>,
  current: string | null,
  allowOrig: boolean,
  onSelect: (hex: string | null) => void,
): void {
  const items: PickerOption[] = [];
  if (allowOrig) {
    items.push({
      id: "__orig__",
      label: "ORIGINAL",
      tabId: "*",
      selected: !current,
      colour: null,
      apply: () => onSelect(null),
    });
  }
  for (const hex of swatches) {
    items.push({
      id: hex,
      label: names[hex] ?? hex.toUpperCase(),
      tabId: "*",
      selected: current?.toLowerCase() === hex.toLowerCase(),
      colour: hex,
      apply: () => onSelect(hex),
    });
  }
  picker.value = {
    title,
    tabs: [],
    activeTab: "*",
    items,
    isColour: true,
    hasThumbs: false,
    customColor: current,
    onCustomColor: (hex) => onSelect(hex),
    query: "",
  };
}

function tabsFromCategory(categoryId: string, usedTabIds: Set<string>): PickerTab[] {
  const folders = partsCatalog.value?.folders[categoryId] ?? [];
  const tabs: PickerTab[] = [{ id: "*", label: "ALL" }];
  for (const f of folders) {
    if (usedTabIds.has(f.id)) tabs.push({ id: f.id, label: f.label.toUpperCase() });
  }
  if (usedTabIds.has("")) tabs.push({ id: "", label: "OTHER" });
  return tabs;
}

function openBuildPicker(): void {
  const items: PickerOption[] = [];
  const used = new Set<string>();
  for (const preset of BODY_PRESETS) {
    const pid = `preset:body:${preset.id}`;
    if (isPartHidden(pid)) continue;
    const tabId = partFolder(pid, preset.values.feminine >= 0.5 ? "female" : "male");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, preset.label),
      tabId,
      selected: !state.bodyMorph.shapeSrc && state.bodyMorph.preset === preset.id,
      apply: () => applyBodyPreset(preset.id),
    });
  }
  for (const w of deduplicatedRoster.value) {
    const pid = `r:${w.primary.id}:body-shape`;
    if (isPartHidden(pid)) continue;
    const tabId = partFolder(pid, "roster-builds");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, `${w.name} Build`),
      tabId,
      selected: state.bodyMorph.shapeSrc === w.primary.id,
      thumb: thumbOf(w.primary.id),
      apply: () => applyBodyRosterShape(w.primary.id),
    });
  }
  picker.value = {
    title: "BODY BUILD (MORPH)",
    tabs: tabsFromCategory("body", used),
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openHeadShapePicker(): void {
  const items: PickerOption[] = [];
  const used = new Set<string>();
  for (const preset of HEAD_PRESETS) {
    const pid = `preset:head:${preset.id}`;
    if (isPartHidden(pid)) continue;
    const tabId = partFolder(pid, "presets");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, preset.label),
      tabId,
      selected: !state.headMorph.shapeSrc && state.headMorph.preset === preset.id,
      apply: () => applyHeadPreset(preset.id),
    });
  }
  for (const w of deduplicatedRoster.value) {
    const pid = `r:${w.primary.id}:head-shape`;
    if (isPartHidden(pid)) continue;
    const tabId = partFolder(pid, "roster-heads");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, `${w.name} Head`),
      tabId,
      selected: state.headMorph.shapeSrc === w.primary.id,
      thumb: thumbOf(w.primary.id),
      apply: () => applyHeadRosterShape(w.primary.id),
    });
  }
  picker.value = {
    title: "HEAD SHAPE (MORPH)",
    tabs: tabsFromCategory("head", used),
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openMascotHeadPicker(): void {
  if (!catalog.value) return;
  const items: PickerOption[] = [
    {
      id: "__none__",
      label: "NONE",
      tabId: "__always__",
      selected: !state.head.special,
      apply: () => {
        state.head.special = "";
        void rebuild(false);
      },
    },
  ];
  catalog.value.kits["10"].special.forEach((sid, idx) => {
    const pid = `10:special:${sid}`;
    if (isPartHidden(pid)) return;
    items.push({
      id: pid,
      label: partLabel(pid, MASCOT_HEAD_LABELS[idx] ?? sid),
      tabId: "mascot-heads",
      selected: state.head.special === sid,
      thumb: thumbOf(`10_${sid}`),
      apply: () => {
        state.head.special = sid;
        void rebuild(false);
      },
    });
  });
  picker.value = {
    title: "MASCOT HEAD",
    tabs: [],
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openFacePicker(): void {
  if (!catalog.value) return;
  const items: PickerOption[] = [];
  const used = new Set<string>();

  for (const w of deduplicatedRoster.value) {
    const pid = `r:${w.primary.id}:face`;
    if (isPartHidden(pid)) continue;
    const tabId = partFolder(pid, "roster-faces");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, w.name),
      tabId,
      selected: state.head.src === w.primary.id,
      thumb: thumbOf(w.primary.id),
      apply: () => {
        const prevHair = state.head.hair;
        state.head = {
          src: w.primary.id,
          hair: !prevHair || prevHair === "orig" || prevHair.startsWith("r:") ? "orig" : prevHair,
          special: "",
          layers: {},
        };
        void rebuild(false);
      },
    });
  }

  for (const kit of ["10", "09"] as const) {
    const faceCat = catalog.value.kits[kit].cats.find((c) => c.key === "face");
    if (!faceCat) continue;
    faceCat.options.forEach((opt, idx) => {
      const pid = `${kit}:face:${opt.id}`;
      if (isPartHidden(pid)) return;
      const tabId = partFolder(pid, kit === "10" ? "faces-2010" : "faces-2009");
      used.add(tabId);
      const tex = Object.values(opt.tex)[0];
      items.push({
        id: pid,
        label: partLabel(pid, `${kit === "10" ? "2010" : "2009"} Face ${String(idx + 1).padStart(2, "0")}`),
        tabId,
        selected: state.head.src === kit && (state.head.layers.face?.id ?? faceCat.options[0]?.id) === opt.id,
        thumb: tex ? thumbOf(`${kit}_${tex}`) : null,
        apply: () => setLayerPick("head", kit, "face", opt.id),
      });
    });
  }

  picker.value = {
    title: "FACE",
    tabs: tabsFromCategory("face", used),
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openHairPicker(): void {
  if (!catalog.value) return;
  const items: PickerOption[] = [];
  const used = new Set<string>();

  if (!isKit(state.head.src)) {
    items.push({
      id: "__orig__",
      label: "ORIGINAL HAIR",
      tabId: "__always__",
      selected: !state.head.special && state.head.hair === "orig",
      apply: () => {
        state.head.hair = "orig";
        state.head.special = "";
        void rebuild(false);
      },
    });
  }
  items.push({
    id: "__bald__",
    label: "BALD / NONE",
    tabId: "__always__",
    selected: !state.head.special && !state.head.hair,
    apply: () => {
      state.head.hair = "";
      state.head.special = "";
      void rebuild(false);
    },
  });

  catalog.value.kits["10"].hair.forEach((h, idx) => {
    const pid = `10:hair:${h.id}`;
    if (isPartHidden(pid)) return;
    const tabId = partFolder(pid, "hair-2010");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, `2010 Hair ${String(idx + 1).padStart(2, "0")}`),
      tabId,
      selected: !state.head.special && state.head.hair === `10:${h.id}`,
      thumb: thumbOf(h.id === "e19" ? "10_e19" : `10_${h.id}_mm_H`),
      apply: () => {
        state.head.hair = `10:${h.id}`;
        state.head.special = "";
        void rebuild(false);
      },
    });
  });

  catalog.value.kits["09"].hairMesh.forEach((hid, idx) => {
    const pid = `09:hair:${hid}`;
    if (isPartHidden(pid)) return;
    const tabId = partFolder(pid, "hair-2009");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, `2009 Hair ${String(idx + 1).padStart(2, "0")}`),
      tabId,
      selected: !state.head.special && state.head.hair === `09:${hid}`,
      thumb: thumbOf(`09_${hid}`),
      apply: () => {
        state.head.hair = `09:${hid}`;
        state.head.special = "";
        void rebuild(false);
      },
    });
  });

  for (const w of deduplicatedRoster.value) {
    const pid = `r:${w.primary.id}:hair`;
    if (isPartHidden(pid)) continue;
    const tabId = partFolder(pid, "roster-hair");
    used.add(tabId);
    items.push({
      id: pid,
      label: partLabel(pid, `${w.name} Hair`),
      tabId,
      selected: !state.head.special && state.head.hair === `r:${w.primary.id}`,
      thumb: thumbOf(w.primary.id),
      apply: () => {
        state.head.hair = `r:${w.primary.id}`;
        state.head.special = "";
        void rebuild(false);
      },
    });
  }

  picker.value = {
    title: "HAIR STYLE",
    tabs: tabsFromCategory("hair", used),
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openLayerPicker(
  title: string,
  categoryId: string,
  scope: "head" | "body",
  layerKey: string,
  allowNone = true,
): void {
  if (!catalog.value) return;
  const curSrc = scope === "head" ? state.head.src : state.body.src;
  const curPick = layerMapOf(state, layerKey)[layerKey];
  const items: PickerOption[] = [];
  const used = new Set<string>();

  if (allowNone) {
    items.push({
      id: "__none__",
      label: "NONE",
      tabId: "__always__",
      selected: !curPick,
      apply: () => setLayerPick(scope, "10", layerKey, ""),
    });
  }

  for (const kit of ["10", "09"] as const) {
    const cat = catalog.value.kits[kit].cats.find((c) => c.key === layerKey);
    if (!cat) continue;
    cat.options.forEach((opt, idx) => {
      const pid = `${kit}:${layerKey}:${opt.id}`;
      if (isPartHidden(pid)) return;
      const tabId = partFolder(pid, `${layerKey}-${kit === "10" ? "2010" : "2009"}`);
      used.add(tabId);
      const tex = Object.values(opt.tex)[0];
      items.push({
        id: pid,
        label: partLabel(pid, `${kit === "10" ? "2010" : "2009"} ${title} ${String(idx + 1).padStart(2, "0")}`),
        tabId,
        selected: curSrc === kit && curPick?.id === opt.id,
        thumb: tex ? thumbOf(`${kit}_${tex}`) : null,
        apply: () => setLayerPick(scope, kit, layerKey, opt.id),
      });
    });
  }

  picker.value = {
    title: title.toUpperCase(),
    tabs: tabsFromCategory(categoryId, used),
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openMeshCutPicker(kind: "pants" | "jacket"): void {
  if (!catalog.value) return;
  const isPants = kind === "pants";
  const currentCut = isPants ? state.body.pants : state.body.jacket;
  const items: PickerOption[] = [
    {
      id: "__none__",
      label: "NONE",
      tabId: "__always__",
      selected: !currentCut,
      apply: () => {
        if (isPants) state.body.pants = "";
        else state.body.jacket = "";
        void rebuild(false);
      },
    },
  ];
  for (const kit of ["10", "09"] as const) {
    const map = isPants ? catalog.value.kits[kit].pants : catalog.value.kits[kit].jackets;
    const names = isPants ? PANTS_NAMES : JACKET_NAMES;
    Object.entries(map).forEach(([code, texList], idx) => {
      const pid = `${kit}:${kind}-mesh:${code}`;
      if (isPartHidden(pid)) return;
      items.push({
        id: pid,
        label: partLabel(pid, `${kit === "10" ? "2010" : "2009"} ${names[idx] ?? code}`),
        tabId: kit,
        selected: state.body.src === kit && currentCut === code,
        thumb: texList[0] ? thumbOf(`${kit}_${isPants ? "p" : "j"}${code}_${texList[0]}`) : null,
        apply: () => {
          ensureBodyOnKit(kit);
          if (isPants) {
            state.body.pants = code;
            if (!texList.includes(state.body.ptex ?? "")) state.body.ptex = texList[0] ?? "";
          } else {
            state.body.jacket = code;
            if (!texList.includes(state.body.jtex ?? "")) state.body.jtex = texList[0] ?? "";
          }
          void rebuild(false);
        },
      });
    });
  }
  picker.value = {
    title: isPants ? "PANTS / SHORTS MESH" : "JACKET / COAT MESH",
    tabs: [
      { id: "*", label: "ALL" },
      { id: "10", label: "2010 MESHES" },
      { id: "09", label: "2009 MESHES" },
    ],
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openMeshTexturePicker(kind: "pants" | "jacket"): void {
  if (!catalog.value || !isKit(state.body.src)) return;
  const kit = state.body.src;
  const isPants = kind === "pants";
  const cut = isPants ? state.body.pants : state.body.jacket;
  if (!cut) return;
  const texList = (isPants ? catalog.value.kits[kit].pants[cut] : catalog.value.kits[kit].jackets[cut]) ?? [];
  const currentTex = isPants ? state.body.ptex : state.body.jtex;
  const items: PickerOption[] = [];
  texList.forEach((tex, idx) => {
    const pid = `${kit}:${kind}-tex:${cut}:${tex}`;
    if (isPartHidden(pid)) return;
    items.push({
      id: pid,
      label: partLabel(pid, `Pattern ${String(idx + 1).padStart(2, "0")}`),
      tabId: "*",
      selected: currentTex === tex,
      thumb: thumbOf(`${kit}_${isPants ? "p" : "j"}${cut}_${tex}`),
      apply: () => {
        if (isPants) state.body.ptex = tex;
        else state.body.jtex = tex;
        void rebuild(false);
      },
    });
  });
  picker.value = {
    title: isPants ? "PANTS / SHORTS TEXTURE" : "JACKET / COAT TEXTURE",
    tabs: [],
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function openMascotSuitPicker(): void {
  const items: PickerOption[] = [
    {
      id: "__none__",
      label: "NONE",
      tabId: "*",
      selected: !isMascot(state.body.src),
      apply: () => {
        if (isMascot(state.body.src)) {
          state.body = customBody("10");
          state.head.special = "";
          void rebuild(false);
        }
      },
    },
    ...MASCOT_SUIT_DEFS.map((m) => ({
      id: `10:mascot:${m.id}`,
      label: partLabel(`10:mascot:${m.id}`, m.label),
      tabId: "*",
      selected: state.body.src === m.id,
      thumb: thumbOf(`10_${m.head}`),
      apply: () => {
        state.body = { ...customBody("10"), src: m.id };
        state.head.special = MASCOT_HEAD_FOR[m.id as Creator2MascotId];
        void rebuild(true);
      },
    })),
  ];
  picker.value = {
    title: "MASCOT SUIT",
    tabs: [],
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

function accessoriesForCategory(categoryId: string): Creator2PartItem[] {
  if (!partsCatalog.value) return [];
  return partsCatalog.value.items.filter(
    (item) => item.kind === "accessory" && item.category === categoryId && !item.hidden,
  );
}

const equippedAccessoriesInCategory = computed(() => {
  const catId = activeCategory.value?.id;
  if (!catId || !["hats_caps", "masks_etc", "weapons_props"].includes(catId)) return [];
  const out: Array<{ acc: Creator2State["acc"][number]; index: number; label: string }> = [];
  state.acc.forEach((acc, index) => {
    const pid = `${acc.kit}:acc:${acc.id}`;
    const item = partsById.value.get(pid);
    if ((item?.category ?? "hats_caps") === catId) {
      out.push({ acc, index, label: item?.label ?? `${acc.kit} ${acc.id}` });
    }
  });
  return out;
});

function openAccessoryPicker(categoryId: string, title: string): void {
  const list = accessoriesForCategory(categoryId);
  const used = new Set<string>();
  const items: PickerOption[] = list.map((part) => {
    const kit = part.kit as Creator2KitId;
    const aid = part.optionId ?? "";
    const tabId = part.subcategory ?? "";
    used.add(tabId);
    const equipped = state.acc.some((a) => a.kit === kit && a.id === aid);
    return {
      id: part.id,
      label: equipped ? `✓ ${part.label}` : part.label,
      tabId,
      selected: equipped,
      thumb: thumbOf(part.thumbKey),
      apply: () => toggleAccessory(kit, aid),
    };
  });
  picker.value = {
    title,
    tabs: tabsFromCategory(categoryId, used),
    activeTab: "*",
    items,
    isColour: false,
    hasThumbs: true,
    query: "",
  };
}

// ------------------------------------------------------------------ detail rows per Appearance category

function layerDisplay(scope: "head" | "body", key: string, fallbackDefault = "None"): string {
  const src = scope === "head" ? state.head.src : state.body.src;
  if (!isKit(src)) return fallbackDefault;
  const pick = layerMapOf(state, key)[key];
  if (!pick) return fallbackDefault;
  return partLabel(`${src}:${key}:${pick.id}`, pick.id);
}

function colourDisplay(hex: string | null | undefined, names: Record<string, string>): string {
  if (!hex) return "Original";
  return names[hex.toLowerCase()] ?? hex.toUpperCase();
}

// ------------------------------------------------------------------ unified base mesh parts

let slideRaf = 0;
let fitPending = false;
let paintPending = false;
let framePending = false;
/** Sliders that move the head up or down, which the camera then follows. */
const TALL_SLIDERS = new Set<UnifiedSliderKey>(["height", "neckHeight", "abdomenHeight", "legsHeight", "feetHeight"]);

/** Show slider changes, at most once per frame however fast they come in. */
function flushSliders(): void {
  slideRaf = 0;
  if (disposed || !stage.value) return;
  const snap = snapshotState();
  const compared = sculpt.shown();
  if (compared && snap.unified) Object.assign(snap.unified, clonePlain(compared));
  if (fitPending) {
    stage.value.fitRig(snap);
    stats.value = stage.value.getStats() ?? stats.value;
  }
  if (paintPending) void stage.value.repaintBody(snap);
  if (framePending) stage.value.frame();
  fitPending = paintPending = framePending = false;
  // Sculpt edits are kept once they are applied
  if (!sculpt.isOpen) persistCurrent();
}

function setSlider(key: UnifiedSliderKey, value: number): void {
  if (!state.unified) return;
  state.unified.sliders[key] = clampSlider(Math.round(value));
  if (key === "muscleDefinition") paintPending = true;
  else fitPending = true;
  slideRaf ||= requestAnimationFrame(flushSliders);
}

/** The end of a drag, a step or a reset. */
function commitSlider(key: UnifiedSliderKey): void {
  if (!TALL_SLIDERS.has(key)) return;
  framePending = true;
  slideRaf ||= requestAnimationFrame(flushSliders);
}

function stepSlider(key: UnifiedSliderKey, delta: number): void {
  if (!state.unified) return;
  const before = state.unified.sliders[key];
  setSlider(key, before + delta);
  if (state.unified.sliders[key] === before) return;
  commitSlider(key);
  playMenuCue("select");
}

function resetSliders(keys: readonly UnifiedSliderKey[]): void {
  for (const key of keys) {
    if (!state.unified || !isSliderSet(key)) continue;
    if (isPairedSlider(key)) delete state.unified.asymmetry[key];
    setSlider(key, 0);
    commitSlider(key);
  }
  playMenuCue("toggle");
}

/** Moved from 0, on at least one side. */
function isSliderSet(key: UnifiedSliderKey): boolean {
  const u = state.unified;
  return Boolean(u && (u.sliders[key] || (isPairedSlider(key) && u.asymmetry[key])));
}

// ------------------------------------------------------------------ Face and Body Sculpt

const sculpt = useCreator2Sculpt({
  stage,
  shape: () => state.unified,
  refit: () => {
    fitPending = true;
    slideRaf ||= requestAnimationFrame(flushSliders);
  },
  commit: commitSlider,
  cue: playMenuCue,
  close: (applied) => {
    setView(viewBeforeSculpt);
    screen.value = screenBeforeSculpt;
    if (applied) flash(`${sculpt.title.toUpperCase()} SCULPT APPLIED`);
  },
});
let viewBeforeSculpt: Creator2ViewId = "tex";
let screenBeforeSculpt: ScreenId = "appearance";
const canSculpt = computed(
  () => Boolean(state.unified) && !loadingParts.value && (screen.value === "appearance" || screen.value === "appearanceDetail"),
);

function openSculpt(mode: SculptMode): void {
  if (loadingParts.value) return;
  // Changes that are still waiting for their frame belong to the shape before the session
  if (slideRaf) {
    cancelAnimationFrame(slideRaf);
    flushSliders();
  }
  if (!sculpt.open(mode)) {
    flash(`${mode.toUpperCase()} SCULPT NEEDS THE UNIFIED MODEL AND ITS SLIDERS`, true);
    return;
  }
  viewBeforeSculpt = view.value;
  screenBeforeSculpt = screen.value;
  sculptFocusBack.value = false;
  // Without light the shape can hardly be seen
  if (view.value === "tex" || view.value === "wire") setView("texlit");
  screen.value = "sculpt";
  playMenuCue("confirm");
}

function setEntrancePreview(on: boolean): void {
  if (!state.unified || state.unified.previewEntrance === on) return;
  state.unified.previewEntrance = on;
  playMenuCue("toggle");
  void rebuild(false);
}

/** Installed, visible parts of one kind; clothing only in the category it was filed under in Creator Parts 2. */
function unifiedParts(kind: UnifiedPartKind, categoryId: string): Creator2PartItem[] {
  const m = unifiedManifest.value;
  if (!m || !partsCatalog.value) return [];
  const lists: Record<UnifiedPartKind, ReadonlyArray<{ id: string }>> = {
    "unified-body-morph": m.bodyMorphs,
    "unified-head-morph": m.headMorphs,
    "unified-face": m.faces,
    "unified-body-skin": m.bodySkins ?? [],
    "unified-facial-hair": m.facialHair,
    "unified-hairline": m.hairlines,
    "unified-tattoo": m.tattoos,
    "unified-clothing-layer": m.clothingLayers,
    "unified-clothing-mesh": m.clothingMeshes,
    "unified-hair-mesh": m.hairMeshes,
    "unified-front-hair": m.frontHairMeshes ?? [],
    "unified-eye-type": m.eyeTypes ?? [],
    "unified-eyelashes": m.eyelashes ?? [],
    "unified-eyebrows": m.eyebrows ?? [],
    "unified-makeup": m.makeup ?? [],
    "unified-facepaint": m.facepaint ?? [],
    "unified-entrance-prop": m.entranceProps ?? [],
  };
  const filed = kind === "unified-clothing-layer" || kind === "unified-clothing-mesh";
  const installed = new Set(lists[kind].map((e) => e.id));
  // An entrance may come with a hat or a coat filed elsewhere, which has to be there to take off
  const worn = new Set(categoryId === "entrance_attire" ? state.unified?.entranceAttire.map((p) => p.id) : []);
  return partsCatalog.value.items.filter(
    (item) =>
      item.kind === kind &&
      (!filed || item.category === categoryId || worn.has(item.optionId ?? "")) &&
      !item.hidden &&
      installed.has(item.optionId ?? ""),
  );
}

function openUnifiedPicker(
  title: string,
  kinds: readonly UnifiedPartKind[],
  categoryId: string,
  isOn: (id: string) => boolean,
  noneLabel: string,
  choose: (id: string | null) => void,
): void {
  const used = new Set<string>();
  const parts = kinds.flatMap((kind) => unifiedParts(kind, categoryId)).map((part): PickerOption => {
    const id = part.optionId ?? "";
    const tabId = part.subcategory ?? "";
    used.add(tabId);
    return { id: part.id, label: part.label, tabId, selected: isOn(id), apply: () => choose(id) };
  });
  picker.value = {
    title,
    tabs: tabsFromCategory(categoryId, used),
    activeTab: "*",
    items: [
      {
        id: "__none__",
        label: noneLabel,
        tabId: "__always__",
        selected: !parts.some((p) => p.selected),
        apply: () => choose(null),
      },
      ...parts,
    ],
    isColour: false,
    hasThumbs: false,
    query: "",
  };
}

function dyeRow(key: string, title: string, color: string | null, set: (color: string | null) => void): DetailRow {
  return {
    key,
    label: title,
    display: colourDisplay(color, SWATCH_NAMES),
    swatch: color,
    picker: () =>
      openColourPicker(title, SWATCH_COLOURS, SWATCH_NAMES, color, true, (c) => {
        set(c);
        void rebuild(false);
      }),
  };
}

type PickField = "layers" | "meshes" | "entranceAttire" | "entranceProps";

/** A row for any number of parts worn at once, followed by a dye for each of them. */
function pickRows(field: PickField, label: string, kinds: readonly UnifiedPartKind[], categoryId: string): DetailRow[] {
  const u = state.unified;
  const m = unifiedManifest.value;
  if (!u || !m) return [];
  const names = new Map(kinds.flatMap((kind) => unifiedParts(kind, categoryId).map((p) => [p.optionId ?? "", p.label] as const)));
  const worn = u[field].filter((p) => names.has(p.id));
  const change = (next: UnifiedPick[]) => {
    u[field] = next;
    // Put on entrance gear and see it
    if ((field === "entranceAttire" || field === "entranceProps") && next.length > worn.length) u.previewEntrance = true;
    void rebuild(false);
  };
  const entries = [...m.clothingLayers, ...m.clothingMeshes, ...(m.entranceProps ?? [])];
  return [
    {
      key: `unified_${field}`,
      label,
      display: worn.map((p) => names.get(p.id)).join(", ") || "None",
      picker: () =>
        openUnifiedPicker(label, kinds, categoryId, (id) => worn.some((p) => p.id === id), "NONE", (id) => {
          if (!id) change(u[field].filter((p) => !names.has(p.id)));
          else if (worn.some((p) => p.id === id)) change(u[field].filter((p) => p.id !== id));
          else change([...u[field], { id, color: null }]);
        }),
    },
    ...worn
      .filter((pick) => entries.find((e) => e.id === pick.id)?.dyeable !== false)
      .map((pick) =>
        dyeRow(`unified_${field}_${pick.id}_color`, `${names.get(pick.id)!.toUpperCase()} COLOUR`, pick.color, (c) => {
          u[field] = u[field].map((p): UnifiedPick => (p.id === pick.id ? { ...p, color: c } : p));
        }),
      ),
  ];
}

/** The rows for one entry of the unified menu. */
function unifiedOptionRows(option: UnifiedMenuOption, categoryId: string): DetailRow[] {
  const u = state.unified;
  const m = unifiedManifest.value;
  if (!u || !m || !catalog.value) return [];
  const shared = (from: string, key: string) => partDetailRows(from, catalog.value!).filter((row) => row.key === key);
  const single = (
    key: string,
    label: string,
    kinds: readonly UnifiedPartKind[],
    id: string | null,
    none: string,
    set: (id: string) => void,
  ): DetailRow => ({
    key,
    label,
    display: id ? kinds.map((k) => partsById.value.get(unifiedPartId(k, id))?.label).find(Boolean) ?? id : none,
    picker: () =>
      openUnifiedPicker(label, kinds, categoryId, (x) => x === id, none.toUpperCase(), (next) => {
        set(next ?? "");
        void rebuild(false);
      }),
  });
  const blend = (field: "bodyAmount" | "headAmount", label: string): DetailRow => ({
    key: `unified_${field}`,
    label,
    display: `${Math.round(u[field] * 100)}%`,
    step: (delta) => {
      u[field] = Math.round(Math.min(1, Math.max(0, u[field] + delta * 0.05)) * 100) / 100;
      fitPending = true;
      slideRaf ||= requestAnimationFrame(flushSliders);
      playMenuCue("select");
    },
  });
  /** Overlays that a colour cannot be chosen for say so in the manifest. */
  const dyeable = (list: ReadonlyArray<{ id: string; dyeable?: boolean }> | undefined, id: string) =>
    Boolean(id) && list?.find((e) => e.id === id)?.dyeable !== false;
  /** A colour that falls back to the hair's. */
  const hairTone = (key: string, label: string, color: string | null, set: (c: string | null) => void): DetailRow => ({
    key,
    label,
    display: color ? colourDisplay(color, HAIR_NAMES) : "As Hair",
    swatch: color ?? state.hairColor,
    picker: () =>
      openColourPicker(label, HAIR_COLOURS, HAIR_NAMES, color, true, (c) => {
        set(c);
        void rebuild(false);
      }),
  });

  switch (option) {
    case "sculpt":
      return [{ key: "unified_sculpt", label: "FACE SCULPT", display: "DRAG PINS", enter: () => openSculpt("face") }];
    case "bodySculpt":
      return [{ key: "unified_body_sculpt", label: "BODY SCULPT", display: "DRAG PINS", enter: () => openSculpt("body") }];
    case "base": {
      const toggle = () => {
        const defaultName = (sex: UnifiedSex) => UNIFIED_BASES.find((b) => b.sex === sex)!.name;
        const unnamed = state.name === defaultName(u.sex);
        switchUnifiedSex(u, m);
        if (unnamed) state.name = defaultName(u.sex);
        playMenuCue("toggle");
        void rebuild(true);
      };
      const display = u.sex === "male" ? "Male" : "Female";
      return [{ key: "unified_sex", label: "BASE BODY", display, step: toggle, action: toggle }];
    }
    case "build":
    case "headMorph": {
      // Only for wrestler shapes installed besides the female base
      const target = option === "build" ? "body" : "head";
      const id = target === "body" ? u.bodyMorph : u.headMorph;
      const base = femaleBaseMorph(m, target);
      if (!id && !(target === "body" ? m.bodyMorphs : m.headMorphs).some((e) => e !== base)) return [];
      if (target === "body") {
        const row = single("unified_build", "BUILD", ["unified-body-morph"], id, "Base", (x) => {
          u.bodyMorph = x || null;
          u.bodyAmount = 1;
        });
        return id ? [row, blend("bodyAmount", "BUILD BLEND")] : [row];
      }
      const row = single("unified_head", "HEAD MODEL", ["unified-head-morph"], id, "Base", (x) => {
        u.headMorph = x || null;
        u.headAmount = 1;
      });
      return id ? [row, blend("headAmount", "HEAD BLEND")] : [row];
    }
    case "skinColor": {
      const rows = shared("body", "skin_color");
      if (m.bodySkins?.length || u.bodySkin) {
        rows.push(single("unified_body_skin", "BODY SKIN", ["unified-body-skin"], u.bodySkin, "Base", (id) => (u.bodySkin = id)));
      }
      return rows;
    }
    case "hairColor":
      return shared("hair", "hair_color");
    case "eyeColor":
      return shared("face", "eye_color");
    case "faceSkin":
      if (!m.faces.length && !u.face) return [];
      return [single("unified_face", "FACE", ["unified-face"], u.face, "Base", (id) => (u.face = id))];
    case "hair":
      return [
        single("unified_hair", "HAIRSTYLE", ["unified-hair-mesh"], u.hair === PAINTED_HAIR ? "" : u.hair, "Bald", (id) => {
          // A hairline worn by itself stays on
          if (!id && u.hairline && u.hair === PAINTED_HAIR) return;
          u.hair = id;
        }),
      ];
    case "frontHair":
      // Older saves keep a hairline in `hairline`
      return [
        single(
          "unified_front_hair",
          "FRONT HAIRSTYLE",
          ["unified-front-hair", "unified-hairline"],
          u.frontHair || (u.hair && u.hairline),
          "None",
          (id) => {
            u.frontHair = id;
            u.hairline = "";
            if (u.hair === PAINTED_HAIR) u.hair = "";
          },
        ),
      ];
    case "eyeType":
      return [single("unified_eye_type", "TYPE", ["unified-eye-type"], u.eyeType, "Base", (id) => (u.eyeType = id))];
    case "eyelashes":
      return [single("unified_eyelashes", "TYPE", ["unified-eyelashes"], u.eyelashes, "None", (id) => (u.eyelashes = id))];
    case "eyelashesColor":
      if (!dyeable(m.eyelashes, u.eyelashes)) return [];
      return [dyeRow("unified_eyelashes_color", "COLOUR", u.eyelashesColor, (c) => (u.eyelashesColor = c))];
    case "eyebrows":
      return [single("unified_eyebrows", "TYPE", ["unified-eyebrows"], u.eyebrows, "None", (id) => (u.eyebrows = id))];
    case "eyebrowsColor":
      if (!dyeable(m.eyebrows, u.eyebrows)) return [];
      return [hairTone("unified_eyebrows_color", "COLOUR", u.eyebrowsColor, (c) => (u.eyebrowsColor = c))];
    case "makeup": {
      const row = single("unified_makeup", "MAKEUP", ["unified-makeup"], u.makeup, "None", (id) => (u.makeup = id));
      if (!dyeable(m.makeup, u.makeup)) return [row];
      return [row, dyeRow("unified_makeup_color", "MAKEUP COLOUR", u.makeupColor, (c) => (u.makeupColor = c))];
    }
    case "mouthColor":
      return [dyeRow("unified_mouth_color", "COLOUR", u.mouthColor, (c) => (u.mouthColor = c))];
    case "facialHair": {
      const row = single("unified_facial_hair", "FACIAL HAIR", ["unified-facial-hair"], u.facialHair, "None", (id) => (u.facialHair = id));
      if (!u.facialHair) return [row];
      return [row, hairTone("unified_facial_hair_color", "COLOUR", u.facialHairColor, (c) => (u.facialHairColor = c))];
    }
    case "facepaint": {
      const row = single("unified_facepaint", "FACEPAINT", ["unified-facepaint"], u.facepaint, "None", (id) => (u.facepaint = id));
      if (!dyeable(m.facepaint, u.facepaint)) return [row];
      return [row, dyeRow("unified_facepaint_color", "FACEPAINT COLOUR", u.facepaintColor, (c) => (u.facepaintColor = c))];
    }
    case "hat": {
      const row = single("unified_hat", "HAT / CAP", ["unified-clothing-mesh"], u.hat, "None", (id) => (u.hat = id));
      if (!dyeable(m.clothingMeshes, u.hat)) return [row];
      return [row, dyeRow("unified_hat_color", "COLOUR", u.hatColor, (c) => (u.hatColor = c))];
    }
    case "clothing":
      return [
        ...(categoryId === "masks_etc" && !unifiedParts("unified-clothing-layer", categoryId).length
          ? []
          : pickRows("layers", "SKIN-TIGHT", ["unified-clothing-layer"], categoryId)),
        ...pickRows("meshes", categoryId === "masks_etc" ? "3D MASK" : "3D GARMENT", ["unified-clothing-mesh"], categoryId),
      ];
    case "tattoos":
      return [
        {
          key: "unified_tattoos",
          label: "TATTOOS",
          display: u.tattoos.map((id) => partLabel(unifiedPartId("unified-tattoo", id), id)).join(", ") || "None",
          picker: () =>
            openUnifiedPicker("TATTOOS", ["unified-tattoo"], "tattoo", (id) => u.tattoos.includes(id), "NONE", (id) => {
              if (!id) u.tattoos = [];
              else if (u.tattoos.includes(id)) u.tattoos = u.tattoos.filter((t) => t !== id);
              else u.tattoos = [...u.tattoos, id];
              void rebuild(false);
            }),
        },
        ...shared("tattoo", "ink_over"),
      ];
    case "preview": {
      const toggle = () => setEntrancePreview(!u.previewEntrance);
      return [{ key: "unified_preview", label: "PREVIEW", display: u.previewEntrance ? "Entrance" : "Ring", step: toggle, action: toggle }];
    }
    case "entranceAttire":
      return pickRows("entranceAttire", "ENTRANCE ATTIRE", ["unified-clothing-mesh", "unified-clothing-layer"], categoryId);
    case "entranceProps":
      return pickRows("entranceProps", "ENTRANCE PROPS", ["unified-entrance-prop"], categoryId);
  }
}

/** The rows of the open unified menu, ending in a reset for all sliders in and below it. */
function unifiedDetailRows(): DetailRow[] {
  const u = state.unified;
  const open = openMenus.value.at(-1);
  if (!u || !open) return [];
  const categoryId = openMenus.value[0].id;
  const rows = open.items.flatMap((item): DetailRow[] => {
    if ("option" in item) return unifiedOptionRows(item.option, categoryId);
    if ("menu" in item) {
      const { id } = item.menu;
      const changed = menuSliders(item.menu).filter(isSliderSet).length;
      return [
        {
          key: `menu_${id}`,
          label: menuLabel(item.menu, u.sex),
          display: changed ? `${changed} SET` : "",
          enter: () => openSubmenu(id),
        },
      ];
    }
    const { key, label } = item.slider;
    return [
      {
        key: `slider_${key}`,
        label,
        display: "",
        slider: key,
        step: (delta, held) => stepSlider(key, delta * (held ? 4 : 1)),
        action: () => resetSliders([key]),
      },
    ];
  });
  const sliders = menuSliders(open);
  if (sliders.length) {
    rows.push({
      key: "reset_group",
      label: `RESET ${menuLabel(open, u.sex)}`,
      display: "ALL TO 0",
      action: () => {
        // Proportions from saves made before the 75 sliders have no rows of their own any more
        if (open.id === "body") Object.assign(state, { bodyMorph: defaultBodyMorph(), height: 1, bulk: 1 });
        if (open.id === "head") state.headMorph = defaultHeadMorph();
        fitPending = framePending = true;
        slideRaf ||= requestAnimationFrame(flushSliders);
        resetSliders(sliders);
      },
    });
  }
  return rows;
}

const detailRows = computed<DetailRow[]>(() => {
  const cat = activeCategory.value;
  if (!cat || !catalog.value) return [];
  return state.unified ? unifiedDetailRows() : partDetailRows(cat.id, catalog.value);
});

watch([detailCursor, menuPath, () => detailRows.value.length], () => {
  detailCursor.value = Math.min(detailCursor.value, Math.max(0, detailRows.value.length - 1));
  void nextTick(() => detailScrollEl.value?.querySelector('[data-row-active="true"]')?.scrollIntoView({ block: "nearest" }));
});

/** Rows for wrestlers made of SvR kit and roster parts. */
function partDetailRows(categoryId: string, runtime: Creator2Catalog): DetailRow[] {
  const rows: DetailRow[] = [];

  switch (categoryId) {
    case "body": {
      const buildLabel = state.bodyMorph.shapeSrc
        ? partLabel(
            `r:${state.bodyMorph.shapeSrc}:body-shape`,
            `${rosterById(runtime, state.bodyMorph.shapeSrc)?.name ?? state.bodyMorph.shapeSrc} Build`,
          )
        : state.bodyMorph.preset === "custom"
          ? "Custom Morph"
          : (BODY_PRESETS.find((p) => p.id === state.bodyMorph.preset)?.label ?? "Athletic");
      rows.push({
        key: "body_build",
        label: "BUILD",
        display: buildLabel,
        picker: openBuildPicker,
        step: (delta) => {
          const curIdx = Math.max(0, BODY_PRESETS.findIndex((p) => p.id === state.bodyMorph.preset));
          const next = BODY_PRESETS[(curIdx + delta + BODY_PRESETS.length) % BODY_PRESETS.length];
          applyBodyPreset(next.id);
          playMenuCue("select");
        },
      });
      // Combined single Skin Colour setting — EXCLUSIVELY under BODY!
      rows.push({
        key: "skin_color",
        label: "SKIN COLOUR",
        display: colourDisplay(state.skin, SKIN_NAMES),
        swatch: state.skin,
        picker: () => openColourPicker("SKIN COLOUR", SKIN_COLOURS, SKIN_NAMES, state.skin, true, setSkin),
        step: (delta) => {
          const all: Array<string | null> = [null, ...SKIN_COLOURS];
          const idx = Math.max(0, all.indexOf(state.skin));
          setSkin(all[(idx + delta + all.length) % all.length]);
          playMenuCue("select");
        },
      });
      if (isKit(state.body.src)) {
        const sizes = Object.keys(runtime.kits[state.body.src].skin) as Creator2BodySize[];
        const curSize = state.body.size ?? "mm";
        rows.push({
          key: "body_skin_detail",
          label: "BASE SKIN DETAIL",
          display: SIZES[curSize],
          step: (delta) => {
            const idx = Math.max(0, sizes.indexOf(curSize));
            state.body.size = sizes[(idx + delta + sizes.length) % sizes.length];
            playMenuCue("select");
            void rebuild(false);
          },
        });
      }
      break;
    }

    case "head": {
      const headLabel = state.headMorph.shapeSrc
        ? partLabel(
            `r:${state.headMorph.shapeSrc}:head-shape`,
            `${rosterById(runtime, state.headMorph.shapeSrc)?.name ?? state.headMorph.shapeSrc} Head`,
          )
        : state.headMorph.preset === "custom"
          ? "Custom Morph"
          : (HEAD_PRESETS.find((p) => p.id === state.headMorph.preset)?.label ?? "Balanced");
      rows.push({
        key: "head_shape",
        label: "HEAD SHAPE",
        display: headLabel,
        picker: openHeadShapePicker,
        step: (delta) => {
          const curIdx = Math.max(0, HEAD_PRESETS.findIndex((p) => p.id === state.headMorph.preset));
          const next = HEAD_PRESETS[(curIdx + delta + HEAD_PRESETS.length) % HEAD_PRESETS.length];
          applyHeadPreset(next.id);
          playMenuCue("select");
        },
      });
      const specialIdx = state.head.special ? runtime.kits["10"].special.indexOf(state.head.special) : -1;
      rows.push({
        key: "mascot_head",
        label: "MASCOT HEAD",
        display: specialIdx >= 0 ? partLabel(`10:special:${state.head.special}`, MASCOT_HEAD_LABELS[specialIdx] ?? state.head.special!) : "None",
        picker: openMascotHeadPicker,
      });
      break;
    }

    case "face": {
      const faceDisplay = isKit(state.head.src)
        ? layerDisplay("head", "face", `${state.head.src === "10" ? "2010" : "2009"} Default`)
        : partLabel(`r:${state.head.src}:face`, rosterById(runtime, state.head.src)?.name ?? state.head.src);
      rows.push({ key: "face", label: "FACE", display: faceDisplay, picker: openFacePicker });
      rows.push({
        key: "eye_color",
        label: "EYE COLOUR",
        display: colourDisplay(state.eyeColor, EYE_NAMES),
        swatch: state.eyeColor,
        picker: () => openColourPicker("EYE COLOUR", EYE_COLOURS, EYE_NAMES, state.eyeColor, true, setEyeColor),
        step: (delta) => {
          const all: Array<string | null> = [null, ...EYE_COLOURS];
          const idx = Math.max(0, all.indexOf(state.eyeColor));
          setEyeColor(all[(idx + delta + all.length) % all.length]);
          playMenuCue("select");
        },
      });
      rows.push({
        key: "eyes",
        label: "EYE SHAPE",
        display: layerDisplay("head", "eye", isKit(state.head.src) ? "Default" : "Roster Eyes"),
        picker: () => openLayerPicker("Eye Shape", "face", "head", "eye", false),
      });
      rows.push({
        key: "brows",
        label: "EYEBROWS",
        display: layerDisplay("head", "brow", "None"),
        picker: () => openLayerPicker("Eyebrows", "face", "head", "brow", true),
      });
      rows.push({
        key: "lips",
        label: "LIPS",
        display: layerDisplay("head", "lip", "Default"),
        picker: () => openLayerPicker("Lips", "face", "head", "lip", true),
      });
      rows.push({
        key: "paint",
        label: "FACE PAINT",
        display: layerDisplay("head", "paint", "None"),
        picker: () => openLayerPicker("Face Paint", "face", "head", "paint", true),
      });
      break;
    }

    case "hair": {
      const parsed = parseHairSpec(state.head.hair, state.head.src);
      const hairDisplay =
        parsed.kind === "bald"
          ? "Bald"
          : parsed.kind === "orig"
            ? "Original"
            : parsed.kind === "roster"
              ? partLabel(`r:${parsed.rosterId}:hair`, `${rosterById(runtime, parsed.rosterId)?.name ?? parsed.rosterId} Hair`)
              : partLabel(`${parsed.kit}:hair:${parsed.id}`, `${parsed.kit === "10" ? "2010" : "2009"} ${parsed.id}`);
      rows.push({ key: "hair_style", label: "HAIR STYLE", display: hairDisplay, picker: openHairPicker });
      rows.push({
        key: "hair_color",
        label: "HAIR COLOUR",
        display: colourDisplay(state.hairColor, HAIR_NAMES),
        swatch: state.hairColor,
        picker: () =>
          openColourPicker("HAIR COLOUR", HAIR_COLOURS, HAIR_NAMES, state.hairColor, false, (c) => {
            if (c) setHairColor(c);
          }),
        step: (delta) => {
          const idx = Math.max(0, HAIR_COLOURS.indexOf(state.hairColor as (typeof HAIR_COLOURS)[number]));
          setHairColor(HAIR_COLOURS[(idx + delta + HAIR_COLOURS.length) % HAIR_COLOURS.length]);
          playMenuCue("select");
        },
      });
      break;
    }

    case "facial_hair":
      rows.push({
        key: "beard",
        label: "FACIAL HAIR",
        display: layerDisplay("head", "beard", "None"),
        picker: () => openLayerPicker("Facial Hair", "facial_hair", "head", "beard", true),
      });
      break;

    case "masks_etc": {
      rows.push({
        key: "mask",
        label: "MASK",
        display: layerDisplay("head", "mask", "None"),
        picker: () => openLayerPicker("Mask", "masks_etc", "head", "mask", true),
      });
      if (state.head.layers.mask) {
        rows.push({
          key: "mask_color",
          label: "MASK COLOUR",
          display: colourDisplay(state.head.layers.mask.color, SWATCH_NAMES),
          swatch: state.head.layers.mask.color,
          picker: () =>
            openColourPicker("MASK COLOUR", SWATCH_COLOURS, SWATCH_NAMES, state.head.layers.mask?.color ?? null, true, (c) =>
              setLayerColor("mask", c),
            ),
        });
      }
      const maskAcc = accessoriesForCategory("masks_etc");
      if (maskAcc.length) {
        rows.push({
          key: "mask_acc",
          label: "GLASSES & FACE GEAR",
          display: `${equippedAccessoriesInCategory.value.length} Equipped`,
          picker: () => openAccessoryPicker("masks_etc", "GLASSES & FACE GEAR"),
        });
      }
      break;
    }

    case "hats_caps":
      rows.push({
        key: "hats_acc",
        label: "HATS & HEADGEAR",
        display: `${equippedAccessoriesInCategory.value.length} Equipped`,
        picker: () => openAccessoryPicker("hats_caps", "HATS & HEADGEAR"),
      });
      break;

    case "ring_attire": {
      rows.push({
        key: "trunks",
        label: "TRUNKS / TIGHTS",
        display: layerDisplay("body", "trunks", "None"),
        picker: () => openLayerPicker("Trunks & Tights", "ring_attire", "body", "trunks", true),
      });
      if (state.body.layers.trunks) {
        rows.push({
          key: "trunks_color",
          label: "TRUNKS COLOUR",
          display: colourDisplay(state.body.layers.trunks.color, SWATCH_NAMES),
          swatch: state.body.layers.trunks.color,
          picker: () =>
            openColourPicker("TRUNKS COLOUR", SWATCH_COLOURS, SWATCH_NAMES, state.body.layers.trunks?.color ?? null, true, (c) =>
              setLayerColor("trunks", c),
            ),
        });
      }
      // Separated Pants Mesh + Pants Pattern Texture + Pants Colour
      const pantsMeshDisplay =
        isKit(state.body.src) && state.body.pants
          ? partLabel(
              `${state.body.src}:pants-mesh:${state.body.pants}`,
              PANTS_NAMES[Object.keys(runtime.kits[state.body.src].pants).indexOf(state.body.pants)] ?? state.body.pants,
            )
          : "None";
      rows.push({
        key: "pants_mesh",
        label: "PANTS MESH",
        display: pantsMeshDisplay,
        picker: () => openMeshCutPicker("pants"),
      });
      if (isKit(state.body.src) && state.body.pants) {
        rows.push({
          key: "pants_tex",
          label: "PANTS TEXTURE",
          display: state.body.ptex
            ? partLabel(`${state.body.src}:pants-tex:${state.body.pants}:${state.body.ptex}`, `Pattern ${state.body.ptex}`)
            : "Default",
          picker: () => openMeshTexturePicker("pants"),
        });
        rows.push({
          key: "pants_color",
          label: "PANTS COLOUR",
          display: colourDisplay(state.body.pcolor, SWATCH_NAMES),
          swatch: state.body.pcolor ?? null,
          picker: () =>
            openColourPicker("PANTS COLOUR", SWATCH_COLOURS, SWATCH_NAMES, state.body.pcolor ?? null, true, (c) => {
              state.body.pcolor = c;
              void rebuild(false);
            }),
        });
      }
      rows.push({
        key: "legs",
        label: "LEGGINGS",
        display: layerDisplay("body", "legs", "None"),
        picker: () => openLayerPicker("Leggings", "ring_attire", "body", "legs", true),
      });
      rows.push({
        key: "belt",
        label: "BELT",
        display: layerDisplay("body", "belt", "None"),
        picker: () => openLayerPicker("Belt", "ring_attire", "body", "belt", true),
      });
      rows.push({
        key: "strap",
        label: "STRAPS & TIES",
        display: layerDisplay("body", "strap", "None"),
        picker: () => openLayerPicker("Straps & Ties", "ring_attire", "body", "strap", true),
      });
      rows.push({
        key: "mascot_suit",
        label: "MASCOT SUIT",
        display: isMascot(state.body.src)
          ? partLabel(`10:mascot:${state.body.src}`, MASCOT_SUIT_DEFS.find((m) => m.id === state.body.src)?.label ?? state.body.src)
          : "None",
        picker: openMascotSuitPicker,
      });
      break;
    }

    case "upper_body":
      rows.push({
        key: "top",
        label: "UPPER ATTIRE",
        display: layerDisplay("body", "top", "None"),
        picker: () => openLayerPicker("Upper Attire", "upper_body", "body", "top", true),
      });
      if (state.body.layers.top) {
        rows.push({
          key: "top_color",
          label: "UPPER ATTIRE COLOUR",
          display: colourDisplay(state.body.layers.top.color, SWATCH_NAMES),
          swatch: state.body.layers.top.color,
          picker: () =>
            openColourPicker("UPPER ATTIRE COLOUR", SWATCH_COLOURS, SWATCH_NAMES, state.body.layers.top?.color ?? null, true, (c) =>
              setLayerColor("top", c),
            ),
        });
      }
      rows.push({
        key: "sleeves",
        label: "SLEEVES",
        display: layerDisplay("body", "sleeves", "None"),
        picker: () => openLayerPicker("Sleeves", "upper_body", "body", "sleeves", true),
      });
      if (state.body.layers.sleeves) {
        rows.push({
          key: "sleeves_color",
          label: "SLEEVES COLOUR",
          display: colourDisplay(state.body.layers.sleeves.color, SWATCH_NAMES),
          swatch: state.body.layers.sleeves.color,
          picker: () =>
            openColourPicker("SLEEVES COLOUR", SWATCH_COLOURS, SWATCH_NAMES, state.body.layers.sleeves?.color ?? null, true, (c) =>
              setLayerColor("sleeves", c),
            ),
        });
      }
      break;

    case "tattoo":
      for (const [key, label] of [
        ["tatfront", "CHEST TATTOO"],
        ["tatback", "BACK TATTOO"],
        ["tatarm", "ARM TATTOO"],
        ["tatleg", "LEG TATTOO"],
        ["tattrunk", "TRUNKS GRAPHIC"],
      ] as const) {
        rows.push({
          key,
          label,
          display: layerDisplay("body", key, "None"),
          picker: () => openLayerPicker(label, "tattoo", "body", key, true),
        });
      }
      rows.push({
        key: "ink_over",
        label: "INK LAYERING",
        display: state.inkOver ? "Over Clothes" : "Under Clothes",
        step: () => {
          state.inkOver = !state.inkOver;
          playMenuCue("toggle");
          void rebuild(false);
        },
        action: () => {
          state.inkOver = !state.inkOver;
          playMenuCue("toggle");
          void rebuild(false);
        },
      });
      break;

    case "gloves":
    case "wristband":
    case "elbow_pad":
    case "knee_pad":
    case "feet": {
      const map: Record<string, { key: string; label: string; colorLabel: string }> = {
        gloves: { key: "glove", label: "GLOVES", colorLabel: "GLOVES COLOUR" },
        wristband: { key: "wrist", label: "WRISTBANDS", colorLabel: "WRISTBANDS COLOUR" },
        elbow_pad: { key: "elbow", label: "ELBOW PADS", colorLabel: "ELBOW PAD COLOUR" },
        knee_pad: { key: "knee", label: "KNEE PADS", colorLabel: "KNEE PAD COLOUR" },
        feet: { key: "boot", label: "BOOTS", colorLabel: "BOOTS COLOUR" },
      };
      const spec = map[categoryId];
      rows.push({
        key: spec.key,
        label: spec.label,
        display: layerDisplay("body", spec.key, "None"),
        picker: () => openLayerPicker(spec.label, categoryId, "body", spec.key, true),
      });
      if (state.body.layers[spec.key]) {
        rows.push({
          key: `${spec.key}_color`,
          label: spec.colorLabel,
          display: colourDisplay(state.body.layers[spec.key].color, SWATCH_NAMES),
          swatch: state.body.layers[spec.key].color,
          picker: () =>
            openColourPicker(spec.colorLabel, SWATCH_COLOURS, SWATCH_NAMES, state.body.layers[spec.key]?.color ?? null, true, (c) =>
              setLayerColor(spec.key, c),
            ),
        });
      }
      break;
    }

    case "entrance_attire": {
      const jacketMeshDisplay =
        isKit(state.body.src) && state.body.jacket
          ? partLabel(
              `${state.body.src}:jacket-mesh:${state.body.jacket}`,
              JACKET_NAMES[Object.keys(runtime.kits[state.body.src].jackets).indexOf(state.body.jacket)] ?? state.body.jacket,
            )
          : "None";
      rows.push({
        key: "jacket_mesh",
        label: "JACKET MESH",
        display: jacketMeshDisplay,
        picker: () => openMeshCutPicker("jacket"),
      });
      if (isKit(state.body.src) && state.body.jacket) {
        rows.push({
          key: "jacket_tex",
          label: "JACKET TEXTURE",
          display: state.body.jtex
            ? partLabel(`${state.body.src}:jacket-tex:${state.body.jacket}:${state.body.jtex}`, `Pattern ${state.body.jtex}`)
            : "Default",
          picker: () => openMeshTexturePicker("jacket"),
        });
        rows.push({
          key: "jacket_color",
          label: "JACKET COLOUR",
          display: colourDisplay(state.body.jcolor, SWATCH_NAMES),
          swatch: state.body.jcolor ?? null,
          picker: () =>
            openColourPicker("JACKET COLOUR", SWATCH_COLOURS, SWATCH_NAMES, state.body.jcolor ?? null, true, (c) => {
              state.body.jcolor = c;
              void rebuild(false);
            }),
        });
      }
      break;
    }

    case "weapons_props":
      rows.push({
        key: "props_acc",
        label: "PROPS & ACCESSORIES",
        display: accessoriesForCategory("weapons_props").length
          ? `${equippedAccessoriesInCategory.value.length} Equipped`
          : "Assign in Creator Parts 2",
        picker: () => openAccessoryPicker("weapons_props", "PROPS & ACCESSORIES"),
      });
      break;
  }

  return rows;
}

function activateDetailRow(row: DetailRow): void {
  if (row.enter) {
    row.enter();
  } else if (row.picker) {
    playMenuCue("confirm");
    row.picker();
  } else if (row.action) {
    row.action();
  } else if (row.step) {
    row.step(1);
  }
}

// ------------------------------------------------------------------ save / open / export

function downloadBlob(data: BlobPart, filename: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function refreshSaved(): void {
  const cat = catalog.value;
  if (!cat) return;
  const open = (raw: unknown) => validateState(raw, cat, unifiedManifest.value);
  savedList.value = [...readSavedCreator2(open), ...readGameCreator2(gameCreator2Records.value, open)];
}

watch(gameCreator2Records, refreshSaved);

function ask(next: Choice): void {
  choiceCursor.value = 0;
  choice.value = next;
  playMenuCue("toggle");
}

function choose(idx: number): void {
  const option = choice.value?.options[idx];
  choice.value = null;
  if (option?.run) option.run();
  else playMenuCue("back");
}

function cancelChoice(): void {
  choice.value = null;
  playMenuCue("back");
}

let storing = false;

async function storeWrestler(id: string | null, destination: Creator2SaveSource, name = state.name): Promise<void> {
  if (storing) return;
  storing = true;
  state.name = name;
  const snap = snapshotState();
  let problem = "";
  const writer = destination === "game" ? saveCreator2ToGame : writeSavedCreator2;
  const stored = await writer(id, snap).catch((error: Error) => {
    problem = error.message;
    return null;
  });
  storing = false;
  downloadBlob(JSON.stringify(snap, null, 2), `${slugifyName(name)}.json`, "application/json");
  if (stored) {
    // The player may have moved on while it was stored
    if (JSON.stringify(snapshotState()) === JSON.stringify(snap)) {
      activeSaved.value = { id: stored, source: destination };
      untouched = null;
      parkUnfinished(snap);
      writeUnfinished(null);
    }
    playMenuCue("confirm");
    flash(destination === "game" ? "SAVED TO GAME AND JSON" : "SAVED TO ROSTER AND JSON");
  } else {
    playMenuCue("deny");
    flash(`ONLY THE JSON FILE WAS SAVED. ${problem.toUpperCase()}`, true);
  }
}

function onSave(): void {
  const destination = effectiveSaveDestination.value;
  const plan = planCreator2Save(savedList.value, activeSaved.value, state.name, destination);
  if (plan.kind === "new") return void storeWrestler(null, destination);
  if (plan.kind === "update") return void storeWrestler(plan.id, destination);
  const copyName = freeCreator2Name(savedList.value, state.name);
  const copy = { label: `SAVE AS COPY: ${copyName.toUpperCase()}`, run: () => void storeWrestler(null, destination, copyName) };
  const cancel = { label: "CANCEL" };
  if (plan.kind === "renamed") {
    ask({
      title: "NAME CHANGED",
      message: `This wrestler is saved as “${plan.from}”. Rename it, or keep both?`,
      options: [{ label: `RENAME TO ${state.name.toUpperCase()}`, run: () => void storeWrestler(plan.id, destination) }, copy, cancel],
    });
  } else if (plan.replaceable) {
    const place = plan.source === "game" ? "game wrestler" : "saved wrestler";
    ask({
      title: "NAME ALREADY SAVED",
      message: `You already have a ${place} called “${plan.name}”.`,
      options: [
        copy,
        {
          label: plan.source === "game" ? "REPLACE THE GAME ONE" : "REPLACE THE SAVED ONE",
          run: () => void storeWrestler(plan.id, destination),
        },
        cancel,
      ],
    });
  } else {
    const otherPlace = plan.source === "game" ? "game" : "browser saves";
    const targetPlace = destination === "game" ? "GAME FILES" : "MY SAVES";
    const targetId = activeSaved.value?.source === destination ? activeSaved.value.id : null;
    ask({
      title: "NAME ALREADY USED",
      message: `“${plan.name}” already exists in ${otherPlace}. Save as a copy, or keep the name in ${targetPlace.toLowerCase()}?`,
      options: [
        copy,
        { label: `SAVE IN ${targetPlace} AS ${state.name.toUpperCase()}`, run: () => void storeWrestler(targetId, destination) },
        cancel,
      ],
    });
  }
}

async function removeSaved(ref: SavedCreator2Ref): Promise<boolean> {
  const remover = ref.source === "game" ? deleteCreator2FromGame : removeSavedCreator2;
  const removed = await remover(ref.id).then(() => true, () => false);
  playMenuCue(removed ? "back" : "deny");
  flash(
    removed
      ? ref.source === "game"
        ? "REMOVED GAME WRESTLER"
        : "REMOVED SAVED WRESTLER"
      : ref.source === "game"
        ? "COULD NOT REMOVE GAME WRESTLER"
        : "THE BROWSER COULD NOT REMOVE IT",
    !removed,
  );
  return removed;
}

async function deleteCurrentSaved(): Promise<void> {
  const current = activeSaved.value;
  if (!current || !(await removeSaved(current))) return;
  if (unfinished.value?.id === current.id && (unfinished.value.source ?? "browser") === current.source) {
    writeUnfinished(null);
  }
  activeSaved.value = null;
  screen.value = "roster";
}

function askAboutUnfinished(): void {
  const work = unfinished.value;
  if (!work) return;
  ask({
    title: "UNFINISHED WORK",
    message: `“${work.state.name}” has changes that were not saved.`,
    options: [
      {
        label: "CONTINUE EDITING",
        run: () => {
          showUnfinished(work);
          openOptions();
        },
      },
      {
        label: "DISCARD THE CHANGES",
        run: () => {
          writeUnfinished(null);
          playMenuCue("back");
        },
      },
      { label: "CANCEL" },
    ],
  });
}

/** A save this version cannot show is never dropped: the player keeps it, downloads it or deletes it. */
function askAboutUnreadable(entry: SavedCreator2): void {
  const options: Choice["options"] = [
    {
      label: "DOWNLOAD ITS FILE",
      run: () => {
        downloadBlob(JSON.stringify(entry.raw, null, 2), `${slugifyName(entry.name)}.json`, "application/json");
        playMenuCue("confirm");
      },
    },
  ];
  if (entry.source === "browser" || gameSavesAvailable.value) {
    options.push({ label: "DELETE IT", run: () => void removeSaved({ id: entry.id, source: entry.source }) });
  }
  options.push({ label: "CANCEL" });
  ask({
    title: "CAN'T OPEN THIS WRESTLER",
    message: `“${entry.name}” uses parts or data this version does not have. It stays saved as it is.`,
    options,
  });
}

function triggerOpenFile(): void {
  fileInput.value?.click();
}

async function onOpenFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !catalog.value) return;
  try {
    const parsed = JSON.parse(await file.text());
    const v = validateState(parsed, catalog.value, unifiedManifest.value);
    if (!v) {
      flash("NOT A VALID CREATOR 2 FILE", true);
      return;
    }
    applyStateObject(v);
    activeSaved.value = null;
    playMenuCue("confirm");
    flash(`OPENED ${v.name.toUpperCase()}`);
    await rebuild(true);
  } catch {
    flash("COULD NOT READ FILE", true);
  }
}

function onRandomize(): void {
  if (!catalog.value) return;
  activeSaved.value = null;
  applyStateObject(randomizeState(catalog.value));
  playMenuCue("confirm");
  void rebuild(true);
}

async function onCapturePng(): Promise<void> {
  if (!stage.value) return;
  const blob = await stage.value.capturePng();
  if (!blob) {
    flash("COULD NOT CAPTURE IMAGE", true);
    return;
  }
  downloadBlob(blob, `${slugifyName(state.name)}.png`, "image/png");
  playMenuCue("confirm");
  flash("PICTURE SAVED");
}

async function onExportGlb(): Promise<void> {
  if (!stage.value || exporting.value) return;
  exporting.value = true;
  try {
    const glb = await stage.value.exportGlb(state.name || "wrestler");
    downloadBlob(glb as unknown as BlobPart, `${slugifyName(state.name)}.glb`, "model/gltf-binary");
    playMenuCue("confirm");
    flash("GLB EXPORTED (VPG RIG 2.0)");
  } catch (err) {
    flash(err instanceof Error ? err.message : "EXPORT FAILED", true);
  } finally {
    exporting.value = false;
  }
}

// ------------------------------------------------------------------ VirtualController input (keyboard + gamepad + pointer)

const CAMERA_INPUTS = new Set<VirtualInput>(["cUp", "cDown", "cLeft", "cRight", "stickUp", "stickDown", "stickLeft", "stickRight"]);
const REPEATABLE = new Set<VirtualInput>(["up", "down", "left", "right", "l", "r"]);
const heldCamera = new Set<VirtualInput>();

function focusBackByMouse(): void {
  if (ignoreHover.value) return;
  if (screen.value === "roster") rosterFocusBack.value = true;
  else if (screen.value === "options") optionsFocusBack.value = true;
  else if (screen.value === "appearance") appearanceFocus.value = { zone: "back" };
  else if (screen.value === "appearanceDetail") detailFocusBack.value = true;
  else if (screen.value === "sculpt") sculptFocusBack.value = true;
  else if (screen.value === "profile") profileFocusBack.value = true;
}

function scrollActiveRosterIntoView(): void {
  void nextTick(() => {
    rosterListEl.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  });
}

function activateProfileCursor(idx: number): void {
  const row = profileRowIds.value[idx];
  if (row === "name") {
    profileNameInput.value?.focus();
    profileNameInput.value?.select();
  } else if (row === "height") {
    nudgeProportion("height", 0.02);
  } else if (row === "width") {
    nudgeProportion("bulk", 0.02);
  } else if (row === "destination") {
    toggleSaveDestination();
  } else if (row === "save") {
    onSave();
  } else if (row === "open") {
    triggerOpenFile();
  } else if (row === "randomize") {
    onRandomize();
  } else if (row === "picture") {
    void onCapturePng();
  } else if (row === "export") {
    void onExportGlb();
  } else if (row === "delete" && canDeleteActiveSaved.value) {
    void deleteCurrentSaved();
  }
}

function handlePickerInput(input: VirtualInput, repeat: boolean): void {
  const p = picker.value;
  if (!p) return;
  const items = filteredPickerItems.value;
  const n = items.length;
  const cols = p.isColour || p.hasThumbs ? 4 : 3;

  if ((input === "l" || input === "r") && p.tabs.length > 1) {
    const at = Math.max(0, p.tabs.findIndex((t) => t.id === p.activeTab));
    const nextTab = p.tabs[(at + (input === "r" ? 1 : -1) + p.tabs.length) % p.tabs.length];
    selectPickerTab(nextTab.id);
    return;
  }
  if (input === "b" && !repeat) {
    closePicker();
    return;
  }
  if (input === "a" && !repeat) {
    const chosen = items[pickerCursor.value];
    if (chosen) choosePickerItem(chosen);
    return;
  }
  if (!n) return;

  let next = Math.min(n - 1, Math.max(0, pickerCursor.value));
  if (input === "up") next = Math.max(0, next - cols);
  else if (input === "down") next = Math.min(n - 1, next + cols);
  else if (input === "left") next = Math.max(0, next - 1);
  else if (input === "right") next = Math.min(n - 1, next + 1);
  else if (input === "l") next = Math.max(0, next - 20);
  else if (input === "r") next = Math.min(n - 1, next + 20);
  else return;

  if (next === pickerCursor.value) {
    playMenuCue("deny");
    return;
  }
  ignoreHover.value = true;
  pickerCursor.value = next;
  playMenuCue("move");
}

function onVirtualInput(input: VirtualInput, repeat: boolean): void {
  if (CAMERA_INPUTS.has(input)) return;
  if (repeat && !REPEATABLE.has(input)) return;

  if (typing.value) {
    if (input === "b" && !repeat) {
      (document.activeElement as HTMLElement | null)?.blur?.();
      typing.value = false;
    }
    return;
  }

  if (choice.value) {
    const n = choice.value.options.length;
    if (input === "up" || input === "down") {
      choiceCursor.value = (choiceCursor.value + (input === "down" ? 1 : -1) + n) % n;
      playMenuCue("move");
    } else if (input === "a" && !repeat) choose(choiceCursor.value);
    else if (input === "b" && !repeat) cancelChoice();
    return;
  }

  if (picker.value) {
    handlePickerInput(input, repeat);
    return;
  }

  if (input === "b" && !repeat) {
    handleBackAction();
    return;
  }

  if (screen.value === "sculpt") {
    handleSculptInput(input, repeat);
    return;
  }

  if (input === "z" && !repeat) {
    setCamMode(camMode.value === "body" ? "face" : "body");
    playMenuCue("toggle");
    return;
  }

  if ((input === "l" || input === "r") && !repeat) {
    const dir = input === "r" ? 1 : -1;
    const at = VIEWS.findIndex((v) => v.id === view.value);
    setView(VIEWS[(at + dir + VIEWS.length) % VIEWS.length].id);
    playMenuCue("toggle");
    return;
  }

  const isUp = input === "up";
  const isDown = input === "down";
  const isLeft = input === "left";
  const isRight = input === "right";

  if (screen.value === "roster") {
    const count = rosterMenuItems.value.length;
    if (isRight) {
      if (!rosterFocusBack.value) {
        ignoreHover.value = true;
        rosterFocusBack.value = true;
        playMenuCue("move");
      }
      return;
    }
    if (isLeft && rosterFocusBack.value) {
      ignoreHover.value = true;
      rosterFocusBack.value = false;
      playMenuCue("move");
      return;
    }
    if (isUp || isDown) {
      ignoreHover.value = true;
      rosterFocusBack.value = false;
      const next = (rosterCursor.value + (isDown ? 1 : -1) + count) % count;
      hoverRoster(next, false);
      playMenuCue("move");
      scrollActiveRosterIntoView();
      return;
    }
    if (input === "a" && !repeat) {
      if (rosterFocusBack.value) return handleBackAction();
      activateRoster(rosterCursor.value);
    }
    return;
  }

  if (screen.value === "options") {
    const count = optionMenuItems.length;
    if (isUp || isDown) {
      ignoreHover.value = true;
      optionsFocusBack.value = false;
      optionsCursor.value = (optionsCursor.value + (isDown ? 1 : -1) + count) % count;
      playMenuCue("move");
      return;
    }
    if (isLeft || isRight) {
      ignoreHover.value = true;
      if (optionsFocusBack.value) {
        if (isLeft) {
          optionsFocusBack.value = false;
          playMenuCue("move");
        }
        return;
      }
      if (isRight) {
        optionsFocusBack.value = true;
        playMenuCue("move");
      }
      return;
    }
    if (input === "a" && !repeat) {
      if (optionsFocusBack.value) return handleBackAction();
      activateOption(optionsCursor.value);
    }
    return;
  }

  if (screen.value === "appearance") {
    const dir = isUp ? "up" : isDown ? "down" : isLeft ? "left" : isRight ? "right" : null;
    if (dir) {
      ignoreHover.value = true;
      const next = moveAppearanceFocus(appearanceFocus.value, dir);
      if (next !== appearanceFocus.value) {
        appearanceFocus.value = next;
        playMenuCue("move");
      }
      return;
    }
    if (input === "a" && !repeat) {
      const f = appearanceFocus.value;
      if (f.zone === "back") return handleBackAction();
      const list = f.zone === "left" ? leftCategories.value : rightCategories.value;
      if (list[f.index]) openAppearanceCategory(list[f.index]);
    }
    return;
  }

  if (screen.value === "appearanceDetail") {
    const rows = detailRows.value;
    const n = rows.length;
    if (isUp) {
      ignoreHover.value = true;
      if (detailFocusBack.value) {
        detailFocusBack.value = false;
        detailCursor.value = Math.max(0, n - 1);
      } else if (detailCursor.value === 0) {
        detailFocusBack.value = true;
      } else {
        detailCursor.value -= 1;
      }
      playMenuCue("move");
      return;
    }
    if (isDown) {
      ignoreHover.value = true;
      if (detailFocusBack.value) {
        detailFocusBack.value = false;
        detailCursor.value = 0;
      } else {
        detailCursor.value = (detailCursor.value + 1) % Math.max(1, n);
      }
      playMenuCue("move");
      return;
    }
    if (isLeft || isRight) {
      ignoreHover.value = true;
      if (detailFocusBack.value) {
        if (isLeft) {
          detailFocusBack.value = false;
          playMenuCue("move");
        }
        return;
      }
      const row = rows[detailCursor.value];
      if (row?.step) row.step(isRight ? 1 : -1, repeat);
      else if (row?.enter && isRight && !repeat) row.enter();
      else if (isRight) {
        detailFocusBack.value = true;
        playMenuCue("move");
      }
      return;
    }
    if (input === "a" && !repeat) {
      if (detailFocusBack.value) return handleBackAction();
      const row = rows[detailCursor.value];
      if (row) activateDetailRow(row);
    }
    return;
  }

  if (screen.value === "profile") {
    const n = profileRowIds.value.length;
    if (isUp) {
      ignoreHover.value = true;
      if (profileFocusBack.value) {
        profileFocusBack.value = false;
        profileCursor.value = n - 1;
      } else if (profileCursor.value === 0) {
        profileFocusBack.value = true;
      } else {
        profileCursor.value -= 1;
      }
      playMenuCue("move");
      return;
    }
    if (isDown) {
      ignoreHover.value = true;
      if (profileFocusBack.value) {
        profileFocusBack.value = false;
        profileCursor.value = 0;
      } else {
        profileCursor.value = (profileCursor.value + 1) % n;
      }
      playMenuCue("move");
      return;
    }
    if (isLeft || isRight) {
      ignoreHover.value = true;
      if (profileFocusBack.value) {
        if (isLeft) {
          profileFocusBack.value = false;
          playMenuCue("move");
        }
        return;
      }
      const row = currentProfileRowId.value;
      if (row === "height") nudgeProportion("height", isRight ? 0.02 : -0.02);
      else if (row === "width") nudgeProportion("bulk", isRight ? 0.02 : -0.02);
      else if (row === "destination" && !repeat) toggleSaveDestination();
      else if (isRight) {
        profileFocusBack.value = true;
        playMenuCue("move");
      }
      return;
    }
    if (input === "a" && !repeat) {
      if (profileFocusBack.value) return handleBackAction();
      activateProfileCursor(profileCursor.value);
    }
  }
}

function handleSculptInput(input: VirtualInput, repeat: boolean): void {
  ignoreHover.value = true;
  if (input === "up" || input === "down") {
    if (sculptFocusBack.value) sculptFocusBack.value = false;
    else if (input === "up" && sculpt.cursor === sculpt.rows[0].id) sculptFocusBack.value = true;
    else sculpt.moveCursor(input === "up" ? -1 : 1);
    playMenuCue("move");
  } else if (input === "left" || input === "right") {
    if (!sculptFocusBack.value) sculpt.currentRow()?.step?.(input === "right" ? 1 : -1, repeat);
  } else if (repeat) {
    return;
  } else if (input === "a") {
    if (sculptFocusBack.value) handleBackAction();
    else sculpt.currentRow()?.act?.();
  } else if (input === "z") {
    sculpt.cycleView();
  } else if ((input === "l" || input === "r") && !sculpt.confirming) {
    sculpt.stepRegion(input === "r" ? 1 : -1);
  }
}

function onKeyDown(e: KeyboardEvent): void {
  if (screen.value === "sculpt" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (!sculpt.confirming) sculpt.undo();
    return;
  }
  if (e.altKey || e.ctrlKey || e.metaKey) return;

  if (typing.value) {
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      e.stopImmediatePropagation();
      (document.activeElement as HTMLElement | null)?.blur?.();
      typing.value = false;
    }
    return;
  }

  if (e.key === "/" && screen.value === "roster" && !picker.value && !choice.value) {
    e.preventDefault();
    rosterSearchInput.value?.focus();
    return;
  }

  // Let keyboard users press Enter/Space on focused HUD buttons or sliders natively
  if (
    (e.key === "Enter" || e.key === " ") &&
    e.target instanceof Element &&
    e.target.closest(".c2-stage-controls, .sculpt-panel .sculpt-btn, .morph-panel, .slider-row__reset, .picker-tabs, .picker-close")
  ) {
    return;
  }

  const input = virtualInputFor(e);
  if (!input) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (CAMERA_INPUTS.has(input)) heldCamera.add(input);
  onVirtualInput(input, e.repeat);
}

function onKeyUp(e: KeyboardEvent): void {
  const input = virtualInputFor(e);
  if (input) heldCamera.delete(input);
}

function onPointerDown(e: PointerEvent): void {
  if (isInteractivePointerTarget(e)) return;
  const input = virtualInputFor(e);
  if (!input) return;
  e.preventDefault();
  onVirtualInput(input, false);
}

function releaseCamera(): void {
  heldCamera.clear();
}

let camRaf = 0;
let lastCamTime = 0;
function tickCamera(now: number): void {
  const dt = lastCamTime ? Math.min((now - lastCamTime) / 1000, 0.1) : 0;
  lastCamTime = now;
  if (stage.value && heldCamera.size && dt && !typing.value) {
    const orbit =
      (heldCamera.has("stickLeft") || heldCamera.has("cLeft") ? 1 : 0) -
      (heldCamera.has("stickRight") || heldCamera.has("cRight") ? 1 : 0);
    const zoom =
      (heldCamera.has("stickDown") || heldCamera.has("cDown") ? 1 : 0) -
      (heldCamera.has("stickUp") || heldCamera.has("cUp") ? 1 : 0);
    if (orbit || zoom) stage.value.nudgeCamera(orbit * 2.1 * dt, zoom * 12 * dt);
  }
  camRaf = requestAnimationFrame(tickCamera);
}

// ------------------------------------------------------------------ lifecycle

/** Open on what the address asks for, e.g. `?preset=2010_Jeff&hair=` or `?unified=female&view=clay&cam=face`. */
async function openQuery(q: UnifiedQuery, fallback: DeduplicatedRosterWrestler | undefined): Promise<void> {
  view.value = VIEWS.find((v) => v.id === q.view)?.id ?? "tex";
  camMode.value = q.cam ?? "body";
  const manifest = unifiedManifest.value;
  let isRow: (item: RosterMenuItem) => boolean;
  let found = true;
  if (q.calibration && !legacyRoster && calibrationEntries.value.length) {
    const fit = findRosterEntry(calibrationEntries.value, q.calibration, (e) => [e.label, e.morph]);
    if (!fit) flash(`NO CALIBRATION FIT FOR ${q.calibration.toUpperCase()}`, true);
    calibrating.value = true;
    slidersOnly.value = !!q.slidersOnly && canCompare.value;
    const selected = fit ?? calibrationEntries.value[0];
    loadCalibrationFit(selected);
    isRow = (item) => item.fit?.id === selected.id;
    found = Boolean(fit);
  } else if (q.sex) {
    loadUnifiedBase(q.sex);
    isRow = (item) => item.sex === q.sex;
  } else {
    const wanted = q.preset ?? q.roster ?? q.calibration ?? "";
    const names = (id: string) => catalog.value!.roster.filter((r) => r.id === id).map((r) => r.name);
    const presets = manifest?.rosterPresets?.filter((p) => unifiedPresetIds.value.has(p.id)) ?? [];
    const preset = findRosterEntry(presets, wanted, (p) => [p.label, ...names(p.id)]);
    if (q.preset && !preset && !legacyRoster) flash(`NO UNIFIED PRESET FOR ${wanted.toUpperCase()}`, true);
    const newest = wrestlerChoices.value.map((w) => w.primary);
    const entry = findRosterEntry([...newest, ...catalog.value!.roster], preset?.id ?? wanted, (r) => [r.name]);
    if (!entry) flash(`${wanted.toUpperCase()} IS NOT ON THE ROSTER`, true);
    const wrestler = entry ? { key: entry.name.trim().toLowerCase(), name: entry.name, primary: entry } : fallback;
    if (!wrestler || !(await loadRosterWrestlerState(wrestler))) return;
    // Compare the same dressed preset on the reference and the slider fit.
    // Replace all geometric values together so they never stack on the morph.
    if (q.preset && preset && !legacyRoster && state.unified && manifest && q.slidersOnly !== undefined) {
      const fit = calibrationEntries.value.find((e) => e.id === preset.id);
      if (fit && (!q.slidersOnly || fit.reconstruction)) {
        const shape = calibrationState(fit, manifest, q.slidersOnly);
        shape.sliders.muscleDefinition = state.unified.sliders.muscleDefinition;
        const { sliderProfile, bodyMorph, headMorph, sliders } = shape;
        Object.assign(state.unified, { sliderProfile, bodyMorph, headMorph, sliders });
      }
    }
    isRow = (item) => item.wrestlerId === wrestler.primary.id;
    found = Boolean(entry);
  }
  if (state.unified && found) {
    applyUnifiedQuery(state.unified, q, manifest);
    state.skin = q.skin ?? state.skin;
    state.eyeColor = q.eyes ?? state.eyeColor;
    state.hairColor = q.hairColor ?? state.hairColor;
  }
  const row = rosterMenuItems.value.findIndex(isRow);
  if (row < 0) return;
  rosterCursor.value = row;
  queriedRow = rosterMenuItems.value[row].key;
}

let stopGamepad: (() => void) | null = null;
let stopWatchingSaves: (() => void) | null = null;

onMounted(async () => {
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("keyup", onKeyUp);
  window.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("blur", releaseCamera);
  stopGamepad = pollGamepadBindings(
    (binding, repeat) => {
      const input = virtualInputForBinding(binding);
      if (!input) return;
      if (CAMERA_INPUTS.has(input)) heldCamera.add(input);
      onVirtualInput(input, repeat);
    },
    {
      onRelease(binding) {
        const input = virtualInputForBinding(binding);
        if (input) heldCamera.delete(input);
      },
      repeat(binding) {
        const input = virtualInputForBinding(binding);
        return Boolean(input && REPEATABLE.has(input));
      },
    },
  );
  camRaf = requestAnimationFrame(tickCamera);
  try {
    const cat = await dataStore.init();
    if (disposed) return;
    catalog.value = cat;
    unifiedManifest.value = await dataStore.unified.manifest();
    partsCatalog.value = await loadCreator2PartsCatalog(cat, unifiedManifest.value);
    if (disposed) return;
    kitsLoaded.value += 1;
    void dataStore.loadKit("09").then(() => {
      if (!disposed) kitsLoaded.value += 1;
    });

    await refreshGameSaves();
    if (disposed) return;
    refreshSaved();
    stopWatchingSaves = onPlayerData(refreshSaved, "creator2");
    readUnfinished();

    if (dataStore.unified.problem) flash(dataStore.unified.problem.toUpperCase(), true);

    // Preload John Cena (newest 2010 version) on initial Roster preview
    const dedup = deduplicatedRoster.value;
    const initial =
      dedup.find((w) => w.primary.id === "2010_Cena") ??
      dedup.find((w) => w.name.toLowerCase() === "john cena") ??
      dedup[0];
    const query = parseUnifiedQuery(location.search);
    if (query && !query.roster && !legacyRoster && !unifiedManifest.value && !dataStore.unified.problem) flash("UNIFIED BASE MESHES ARE NOT INSTALLED", true);
    if (query && (unifiedManifest.value || !query.sex)) {
      await openQuery(query, initial);
    } else if (initial) {
      await loadRosterWrestlerState(initial);
      const itemIdx = rosterMenuItems.value.findIndex((i) => i.wrestlerId === initial.primary.id);
      if (itemIdx >= 0) rosterCursor.value = itemIdx;
    }

    await nextTick();
    if (!stageCanvas.value || disposed) return;
    stage.value = new Creator2Stage(stageCanvas.value, dataStore);
    stage.value.view = view.value;
    stage.value.camMode = camMode.value;
    stageReady.value = true;
    await rebuild(true);
  } catch (err) {
    if (!disposed) bootError.value = err instanceof Error ? err.message : String(err);
  }
});

onBeforeUnmount(() => {
  disposed = true;
  window.clearTimeout(toastTimer);
  window.clearTimeout(previewTimer);
  document.removeEventListener("keydown", onKeyDown);
  document.removeEventListener("keyup", onKeyUp);
  window.removeEventListener("pointerdown", onPointerDown);
  window.removeEventListener("blur", releaseCamera);
  stopGamepad?.();
  stopWatchingSaves?.();
  cancelAnimationFrame(camRaf);
  cancelAnimationFrame(slideRaf);
  sculpt.dispose();
  stage.value?.dispose();
  stage.value = null;
});
</script>

<style scoped>
.stage-canvas {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  cursor: grab;
}

.stage-canvas:active {
  cursor: grabbing;
}

/* ----------------------------------------------------------- Booth HUD controls & pills */

.c2-stage-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: center;
}

.c2-btn-group {
  display: inline-flex;
  border: 1px solid rgba(208, 172, 255, 0.45);
  background: rgba(12, 8, 30, 0.84);
}

.c2-hud-btn {
  padding: 0.24rem 0.56rem;
  border: 0;
  border-right: 1px solid rgba(208, 172, 255, 0.28);
  background: transparent;
  color: #d6c5f5;
  font-family: var(--vpg-font-pixel);
  font-size: 0.72rem;
  letter-spacing: 0.08em;
  cursor: pointer;
}

.c2-hud-btn:last-child {
  border-right: 0;
}

.c2-hud-btn[aria-pressed="true"] {
  background: var(--vpg-cfg-accent-lime);
  color: var(--vpg-cfg-text-active);
}

.c2-hud-btn.c2-hud-btn--sculpt {
  border: 1px solid var(--vpg-cfg-accent-lime);
  background: rgba(12, 8, 30, 0.84);
  color: #c2ff7e;
}

.booth-pill {
  padding: 0.14rem 0.44rem;
  background: rgba(12, 8, 30, 0.8);
  border: 1px solid rgba(208, 172, 255, 0.45);
  color: #e6d4ff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.72rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
}

.booth-pill--name {
  border-color: rgba(182, 255, 116, 0.55);
  color: #c2ff7e;
}

.booth-pill--dim {
  color: #b4a2d6;
  border-color: rgba(208, 172, 255, 0.25);
}

/* ----------------------------------------------------------- Bar inner slots (identical to CharacterEditor) */

.game-bar__label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.game-bar__k {
  text-align: left;
  white-space: nowrap;
}

.game-bar__v {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
}

.val-text {
  max-width: 11.5rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar-slot {
  font-size: 0.85rem;
  opacity: 0.78;
}

.bar-tag {
  padding: 0.05rem 0.38rem;
  font-size: 0.72rem;
  letter-spacing: 0.06em;
  background: rgba(11, 14, 28, 0.72);
  color: var(--vpg-cfg-accent-lime);
  border: 1px solid rgba(182, 255, 116, 0.5);
}

.bar-tag--edited {
  color: var(--vpg-cfg-accent-amber);
  border-color: rgba(255, 208, 137, 0.5);
}

.arrow-btn {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.78rem;
  padding: 0.1rem 0.25rem;
  cursor: pointer;
  opacity: 0.85;
}

.arrow-btn:hover {
  opacity: 1;
}

.mini-swatch {
  width: 1rem;
  height: 1rem;
  border: 1px solid rgba(255, 255, 255, 0.6);
  flex: none;
}

.mini-swatch--default {
  background-image: repeating-linear-gradient(135deg, transparent 0 3px, rgba(255, 255, 255, 0.35) 3px 5px);
}

.inline-text {
  width: 11.5rem;
  padding: 0.18rem 0.4rem;
  border: 2px solid var(--vpg-cfg-frame-border);
  background: rgba(10, 18, 42, 0.92);
  color: #ffffff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.88rem;
  outline: none;
}

/* ----------------------------------------------------------- Split-left (Roster & Options) */

.layer-split-left {
  position: absolute;
  top: 6.2rem;
  left: 0;
  width: 58%;
  bottom: 2.6rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0.5rem 3.2rem 1rem;
  z-index: 6;
}

.layer-split-left--center {
  justify-content: center;
  gap: 1.25rem;
}

.options-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.2rem;
}

.options-meta__name {
  font-family: var(--vpg-font-display);
  font-size: 1.2rem;
  color: #ffffff;
  letter-spacing: 0.08em;
  text-shadow: 2px 2px 0 rgba(5, 8, 18, 0.9);
}

.options-meta__sub {
  font-family: var(--vpg-font-pixel);
  font-size: 0.86rem;
  color: #b7d2ff;
  letter-spacing: 0.06em;
  display: flex;
  align-items: center;
  gap: 0.45rem;
}

.roster-toolbar {
  width: min(100%, 27rem);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-bottom: 0.55rem;
}

.retro-search {
  flex: 1;
}

.retro-search__input {
  width: 100%;
  height: 2rem;
  padding: 0 0.65rem;
  border: 1px solid rgba(182, 210, 255, 0.45);
  background: rgba(14, 24, 52, 0.86);
  color: var(--vpg-cfg-text);
  font-family: var(--vpg-font-pixel);
  font-size: 0.88rem;
  letter-spacing: 0.06em;
  outline: none;
}

.retro-search__input:focus {
  border-color: var(--vpg-cfg-frame-border);
  box-shadow: 0 0 0 2px rgba(204, 168, 255, 0.35);
}

.roster-count {
  font-family: var(--vpg-font-pixel);
  font-size: 0.82rem;
  color: var(--vpg-cfg-accent-lime);
  letter-spacing: 0.08em;
  white-space: nowrap;
}

.menu-stack {
  width: min(100%, 27rem);
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.menu-stack--options {
  width: min(100%, 22.5rem);
  gap: 0.85rem;
}

.menu-stack--scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0.25rem 0.65rem;
  scrollbar-color: var(--vpg-cfg-frame-border) rgba(15, 22, 46, 0.5);
}

/* ----------------------------------------------------------- Appearance 2-column Hub */

.layer-appearance {
  position: absolute;
  top: 21%;
  bottom: 10%;
  left: 3.2%;
  right: 3.2%;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  pointer-events: none;
  z-index: 8;
}

.app-col {
  width: clamp(13rem, 26vw, 22rem);
  display: flex;
  flex-direction: column;
  gap: 0.34rem;
  pointer-events: auto;
}

/* ----------------------------------------------------------- Left-rail Detail & Profile */

.layer-left-rail {
  position: absolute;
  top: 21%;
  bottom: 10%;
  left: 3.8%;
  width: clamp(18rem, 35vw, 28.5rem);
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  z-index: 8;
}

.detail-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 0.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  scrollbar-color: var(--vpg-cfg-frame-border) rgba(15, 22, 46, 0.5);
}

.menu-stack--rail {
  width: 100%;
  gap: 0.36rem;
}

/* ----------------------------------------------------------- Inline Morph Sliders Panel */

.morph-panel {
  padding: 0.55rem 0.65rem;
  background: rgba(12, 20, 46, 0.9);
  border: 2px solid rgba(182, 146, 255, 0.5);
  display: flex;
  flex-direction: column;
  gap: 0.38rem;
}

.morph-panel__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-family: var(--vpg-font-pixel);
  font-size: 0.78rem;
  letter-spacing: 0.08em;
  color: var(--vpg-cfg-accent-lime);
}

.morph-row {
  display: grid;
  grid-template-columns: 7.4rem 1fr 2.8rem;
  align-items: center;
  gap: 0.45rem;
  font-family: var(--vpg-font-pixel);
  font-size: 0.74rem;
  color: #dce8ff;
}

.morph-row input[type="range"] {
  width: 100%;
  accent-color: var(--vpg-cfg-accent-lime);
  cursor: pointer;
}

.morph-row output {
  text-align: right;
  color: var(--vpg-cfg-accent-lime);
}

.equipped-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.25rem 0.35rem;
  background: rgba(24, 42, 86, 0.75);
  border: 1px solid rgba(154, 184, 240, 0.3);
  font-family: var(--vpg-font-pixel);
  font-size: 0.78rem;
  color: #e6f0ff;
}

.equipped-row__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.equipped-row__actions {
  display: flex;
  align-items: center;
  gap: 0.3rem;
}

.mini-color {
  width: 1.5rem;
  height: 1.35rem;
  border: 1px solid rgba(255, 255, 255, 0.5);
  background: transparent;
  padding: 0;
  cursor: pointer;
}

.mini-action {
  padding: 0.16rem 0.45rem;
  border: 1px solid rgba(182, 210, 255, 0.45);
  background: rgba(34, 62, 120, 0.88);
  color: #e8f1ff;
  font-family: var(--vpg-font-pixel);
  font-size: 0.72rem;
  letter-spacing: 0.06em;
  cursor: pointer;
}

.mini-action:hover {
  border-color: var(--vpg-cfg-accent-lime);
  color: var(--vpg-cfg-accent-lime);
}

.mini-action--danger:hover {
  border-color: #ff8a8a;
  color: #ff8a8a;
}

/* ----------------------------------------------------------- Visual Quick Picker Modal */

.picker-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: rgba(6, 4, 18, 0.68);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.picker-box {
  width: min(44rem, calc(100vw - 2rem));
  max-height: 86vh;
  padding: 1rem 1.1rem;
  background: var(--vpg-cfg-modal-bg);
  border: 4px solid var(--vpg-cfg-frame-border);
  box-shadow: 0 0 32px rgba(176, 118, 255, 0.45);
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.picker-box__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.75rem;
  color: var(--vpg-cfg-accent-lime);
  font-family: var(--vpg-font-pixel);
  letter-spacing: 0.1em;
}

.picker-box__head h3 {
  margin: 0;
  font-family: var(--vpg-font-display);
  font-size: 1.05rem;
}

.picker-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.picker-tabs button,
.picker-close {
  background: #24447b;
  color: var(--vpg-cfg-text);
  border: 1px solid #8f9cc7;
  padding: 0.28rem 0.55rem;
  font-family: var(--vpg-font-pixel);
  font-size: 0.78rem;
  letter-spacing: 0.06em;
  cursor: pointer;
}

.picker-tabs button[aria-selected="true"] {
  background: var(--vpg-cfg-accent-lime);
  color: var(--vpg-cfg-text-active);
}

.picker-colour-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.picker-custom-colour {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  font-family: var(--vpg-font-pixel);
  font-size: 0.8rem;
  color: #dce8ff;
}

.picker-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.4rem;
  overflow-y: auto;
  min-height: 0;
  padding-right: 0.2rem;
}

.picker-grid--swatches {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.picker-grid--thumbs {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.picker-cell {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.42rem 0.55rem;
  border: 1px solid rgba(154, 184, 240, 0.34);
  background: rgba(33, 66, 130, 0.85);
  color: var(--vpg-cfg-text);
  font-family: var(--vpg-font-pixel);
  font-size: 0.78rem;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  cursor: pointer;
  text-align: left;
}

.picker-cell--thumb {
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 0.35rem;
  gap: 0.25rem;
}

.picker-cell__img {
  width: 4rem;
  height: 4rem;
  object-fit: contain;
  image-rendering: pixelated;
  background: rgba(10, 16, 36, 0.65);
}

.picker-cell__label {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-cell__swatch {
  width: 1rem;
  height: 1rem;
  border: 1px solid rgba(255, 255, 255, 0.65);
  flex: none;
}

.picker-cell__swatch--default {
  background-image: repeating-linear-gradient(135deg, transparent 0 3px, rgba(255, 255, 255, 0.35) 3px 5px);
}

.picker-cell:hover,
.picker-cell--active {
  background: var(--vpg-cfg-frame-border);
  color: var(--vpg-cfg-text-active);
}

.picker-cell--current {
  border: 2px solid var(--vpg-cfg-accent-lime);
}

.picker-empty {
  grid-column: 1 / -1;
  text-align: center;
  color: #b7c8ee;
  font-family: var(--vpg-font-pixel);
  padding: 1rem;
}

.retro-note {
  margin: 0.35rem 0 0;
  padding: 0.4rem 0.65rem;
  background: rgba(12, 18, 40, 0.88);
  border-left: 3px solid var(--vpg-cfg-accent-lime);
  color: #d7f8b8;
  font-family: var(--vpg-font-pixel);
  font-size: 0.84rem;
  letter-spacing: 0.04em;
}

.c2-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}

.caw-error {
  position: relative;
  z-index: 20;
  margin: auto;
  max-width: 28rem;
  padding: 1.5rem;
  background: var(--vpg-cfg-modal-bg);
  border: 4px solid var(--vpg-cfg-frame-border);
  display: grid;
  gap: 0.75rem;
}

@media (max-width: 900px) {
  .layer-split-left {
    width: 50%;
    padding: 0.5rem 1rem 1rem;
  }
  .app-col {
    width: 34vw;
  }
}
</style>
