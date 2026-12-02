/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  BLIND STRUCTURE BUILDER — Visual Level Editor & TD Quick Actions
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Full-featured blind structure editor for tournament creation:
 * - Preset templates (Hyper-Turbo, Turbo, Standard, Deep Stack, Custom)
 * - Compact TD Quick-Action bar (Apply BBA, +5 Levels, Duration Scaler)
 * - Add/remove/reorder blind levels with smooth TDA stepping
 * - Custom SB/BB/ante/duration per level
 * - Playing levels only; synchronized breaks belong to the engine
 * - Exports BlindLevel[] for tournament creation
 */

import React, { useState, useCallback, useMemo, useEffect } from 'react';
import {
  BLIND_STRUCTURES,
  newTournamentPlayingLevels,
  type BlindLevel,
} from '../../config/blindStructures';
import {
  analyzePlayingStructure,
  applyBbaToLevels,
  extendPlayingLevels,
  scalePlayingLevelDurations,
} from '../../config/mttQuickTemplates';
import './BlindStructureBuilder.css';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type { BlindLevel };

export type StructurePreset = 'hyperTurbo' | 'turbo' | 'regular' | 'deepStack' | 'custom';

interface BlindStructureBuilderProps {
  initialStructure?: BlindLevel[];
  onChange: (levels: BlindLevel[]) => void;
  startingChips?: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
// PRESET & QUICK-ACTION DEFINITIONS
// ═══════════════════════════════════════════════════════════════════════════════

const PRESET_LABELS: Record<StructurePreset, string> = {
  hyperTurbo: 'Hyper-Turbo',
  turbo: 'Turbo',
  regular: 'Standard',
  deepStack: 'Deep Stack',
  custom: 'Custom',
};

const DURATION_PRESETS = [5, 8, 10, 12, 15, 20] as const;

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export const BlindStructureBuilder: React.FC<BlindStructureBuilderProps> = ({
  initialStructure,
  onChange,
  startingChips = 10000,
}) => {
  const [preset, setPreset] = useState<StructurePreset>(initialStructure ? 'custom' : 'regular');
  const [levels, setLevels] = useState<BlindLevel[]>(
    initialStructure || newTournamentPlayingLevels(BLIND_STRUCTURES.regular)
  );

  // ── Preset Loading ──
  const loadPreset = useCallback((p: StructurePreset) => {
    setPreset(p);
    if (p === 'custom') return;

    const base =
      p === 'hyperTurbo'
        ? BLIND_STRUCTURES.hyperTurbo
        : p === 'turbo'
          ? BLIND_STRUCTURES.turbo
          : p === 'deepStack'
            ? BLIND_STRUCTURES.deepStack
            : BLIND_STRUCTURES.regular;

    const newLevels = newTournamentPlayingLevels(base);
    setLevels(newLevels);
  }, []);

  // ── Level Mutations ──
  const updateLevel = useCallback(
    (index: number, field: keyof BlindLevel, value: number | boolean) => {
      setLevels((prev) => {
        const updated = [...prev];
        const nextValue = typeof value === 'number' ? Math.max(0, Math.trunc(value)) : value;
        updated[index] = { ...updated[index], [field]: nextValue };
        // Auto-set BB = 2x SB
        if (field === 'smallBlind' && typeof nextValue === 'number') {
          updated[index].bigBlind = nextValue * 2;
        }
        return updated;
      });
      setPreset('custom');
    },
    []
  );

  const addLevel = useCallback(() => {
    setLevels((prev) => extendPlayingLevels(prev, 1));
    setPreset('custom');
  }, []);

  const handleApplyBba = useCallback(() => {
    setLevels((prev) => applyBbaToLevels(prev, 1));
    setPreset('custom');
  }, []);

  const handleExtendFiveLevels = useCallback(() => {
    setLevels((prev) => extendPlayingLevels(prev, 5));
    setPreset('custom');
  }, []);

  const handleScaleDuration = useCallback((minutes: number) => {
    setLevels((prev) => scalePlayingLevelDurations(prev, minutes));
    setPreset('custom');
  }, []);

  const removeLevel = useCallback((index: number) => {
    setLevels((prev) => {
      if (!prev[index]?.isBreak && prev.filter((row) => !row.isBreak).length <= 3) return prev; // Minimum 3 playing levels
      const updated = prev.filter((_, i) => i !== index);
      // Renumber
      let levelNum = 1;
      const renumbered = updated.map((l) => {
        if (l.isBreak) return l;
        return { ...l, level: levelNum++ };
      });
      setPreset('custom');
      return renumbered;
    });
  }, []);

  const moveLevel = useCallback((fromIndex: number, direction: 'up' | 'down') => {
    setLevels((prev) => {
      const toIndex = direction === 'up' ? fromIndex - 1 : fromIndex + 1;
      if (toIndex < 0 || toIndex >= prev.length) return prev;
      const updated = [...prev];
      [updated[fromIndex], updated[toIndex]] = [updated[toIndex], updated[fromIndex]];
      // Renumber
      let levelNum = 1;
      const renumbered = updated.map((l) => {
        if (l.isBreak) return l;
        return { ...l, level: levelNum++ };
      });
      setPreset('custom');
      return renumbered;
    });
  }, []);

  // Imported drafts retain their exact rows until the operator explicitly edits
  // them. Submission refuses unsupported break markers; no silent conversion.
  useEffect(() => {
    onChange(levels);
  }, [levels, onChange]);

  // ── Stats ──
  const stats = useMemo(
    () => analyzePlayingStructure(levels, startingChips),
    [levels, startingChips]
  );

  const uniformDuration = useMemo(() => {
    const playLevels = levels.filter((row) => !row.isBreak);
    if (playLevels.length === 0) return null;
    const first = playLevels[0].durationMinutes;
    return playLevels.every((row) => row.durationMinutes === first) ? first : null;
  }, [levels]);

  return (
    <div className="blind-structure-builder">
      {/* ── Preset Selector ── */}
      <div className="bsb-presets">
        {(Object.keys(PRESET_LABELS) as StructurePreset[]).map((p) => (
          <button
            type="button"
            key={p}
            className={`bsb-preset-btn ${preset === p ? 'active' : ''}`}
            onClick={() => loadPreset(p)}
          >
            {PRESET_LABELS[p]}
          </button>
        ))}
      </div>

      {/* ── TD Quick-Action Bar ── */}
      <div className="bsb-quick-actions" role="toolbar" aria-label="Structure Quick Actions">
        <div className="bsb-quick-group">
          <button
            type="button"
            className={`bsb-quick-btn ${stats.isBba ? 'active' : ''}`}
            onClick={handleApplyBba}
          >
            Apply BBA
          </button>
          <button type="button" className="bsb-quick-btn" onClick={handleExtendFiveLevels}>
            +5 Levels
          </button>
        </div>
        <div className="bsb-duration-group" role="group" aria-label="Duration Scaler">
          <span className="bsb-duration-label">Level Clock</span>
          {DURATION_PRESETS.map((minutes) => (
            <button
              type="button"
              key={minutes}
              className={`bsb-duration-btn ${uniformDuration === minutes ? 'active' : ''}`}
              onClick={() => handleScaleDuration(minutes)}
            >
              {minutes}m
            </button>
          ))}
        </div>
      </div>

      {/* ── Stats Bar ── */}
      <div className="bsb-stats">
        <div className="bsb-stat">
          <span className="bsb-stat-value">{stats.playLevels}</span>
          <span className="bsb-stat-label">Levels</span>
        </div>
        <div className="bsb-stat">
          <span className="bsb-stat-value">{stats.estimatedDuration}</span>
          <span className="bsb-stat-label">Playing Time</span>
        </div>
        <div className="bsb-stat">
          <span className="bsb-stat-value">{stats.startingBBs} BB</span>
          <span className="bsb-stat-label">Starting Depth</span>
        </div>
        <div className="bsb-stat">
          <span className="bsb-stat-value">{stats.isBba ? 'Big Blind Ante' : 'Standard Ante'}</span>
          <span className="bsb-stat-label">Ante Format</span>
        </div>
        <div className="bsb-stat">
          <span className="bsb-stat-value">+{stats.avgJumpPct}% / Lvl</span>
          <span className="bsb-stat-label">Avg Jump</span>
        </div>
      </div>

      <div className="bsb-break-settings">
        Custom Level Breaks Are Not Supported. Use The Tournament's Synchronized Break Setting.
      </div>
      {levels.some((row) => row.isBreak) && (
        <div className="bsb-break-settings" role="alert">
          Remove Break Rows Before Creating. Existing Saved Tournaments Are Unchanged.
        </div>
      )}

      {/* ── Level Table ── */}
      <div className="bsb-table-wrapper">
        <table className="bsb-table">
          <thead>
            <tr>
              <th className="bsb-col-level">#</th>
              <th className="bsb-col-sb">SB</th>
              <th className="bsb-col-bb">BB</th>
              <th className="bsb-col-ante">Ante</th>
              <th className="bsb-col-duration">Duration</th>
              <th className="bsb-col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {levels.map((level, index) => (
              <tr key={index} className={`bsb-row ${level.isBreak ? 'bsb-break-row' : ''}`}>
                {level.isBreak ? (
                  <>
                    <td colSpan={4} className="bsb-break-label">
                      Unsupported Break
                    </td>
                    <td className="bsb-col-duration">
                      <input
                        type="number"
                        className="bsb-input"
                        value={level.durationMinutes}
                        onChange={(e) =>
                          updateLevel(index, 'durationMinutes', Number(e.target.value))
                        }
                        min={1}
                        max={30}
                      />
                      <span className="bsb-unit">Min</span>
                    </td>
                    <td className="bsb-col-actions">
                      <button
                        type="button"
                        className="bsb-btn-remove"
                        onClick={() => removeLevel(index)}
                        title="Remove Break"
                      >
                        ✕
                      </button>
                    </td>
                  </>
                ) : (
                  <>
                    <td className="bsb-col-level">{level.level}</td>
                    <td className="bsb-col-sb">
                      <input
                        type="number"
                        className="bsb-input"
                        value={level.smallBlind}
                        onChange={(e) => updateLevel(index, 'smallBlind', Number(e.target.value))}
                        min={1}
                      />
                    </td>
                    <td className="bsb-col-bb">
                      <input
                        type="number"
                        className="bsb-input"
                        value={level.bigBlind}
                        onChange={(e) => updateLevel(index, 'bigBlind', Number(e.target.value))}
                        min={2}
                      />
                    </td>
                    <td className="bsb-col-ante">
                      <input
                        type="number"
                        className="bsb-input"
                        value={level.ante}
                        onChange={(e) => updateLevel(index, 'ante', Number(e.target.value))}
                        min={0}
                      />
                    </td>
                    <td className="bsb-col-duration">
                      <input
                        type="number"
                        className="bsb-input"
                        value={level.durationMinutes}
                        onChange={(e) =>
                          updateLevel(index, 'durationMinutes', Number(e.target.value))
                        }
                        min={1}
                        max={120}
                      />
                      <span className="bsb-unit">Min</span>
                    </td>
                    <td className="bsb-col-actions">
                      <div className="bsb-action-group">
                        <button
                          type="button"
                          className="bsb-btn-move"
                          onClick={() => moveLevel(index, 'up')}
                          disabled={index === 0}
                          title="Move Up"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="bsb-btn-move"
                          onClick={() => moveLevel(index, 'down')}
                          disabled={index === levels.length - 1}
                          title="Move Down"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="bsb-btn-remove"
                          onClick={() => removeLevel(index)}
                          title="Remove Level"
                        >
                          ✕
                        </button>
                      </div>
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ── Add Level Button ── */}
      <button type="button" className="bsb-add-level" onClick={addLevel}>
        + Add Level
      </button>
    </div>
  );
};

export default BlindStructureBuilder;
