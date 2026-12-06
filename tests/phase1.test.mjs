import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './_engine.mjs';

const ER = await loadEngine();

test('materials expose solid/doubleSided flags and float mirror', () => {
  const set = ER.materials.normalize({
    A: { color: '#808080', solid: true },
    B: { color: '#808080', doubleSided: true },
    C: { color: '#808080' },
  });
  assert.equal(set.byKey.A.solid, true);
  assert.equal(set.byKey.B.doubleSided, true);
  assert.equal(set.byKey.C.solid, false);
  assert.equal(set.flags[set.ids.A] & 1, 1);
  assert.equal(set.flags[set.ids.B] & 2, 2);
  assert.equal(set.flags[set.ids.C], 0);
  assert.ok(set.flagsF && typeof set.flagsF.length === 'number');
  assert.equal(set.flagsF.length, 32);
  assert.equal(set.flagsF[set.ids.A], 1);
  assert.equal(set.flagsF[set.ids.B], 2);
});

test('realm solid and double-sided assignments match the plan', () => {
  const erdtree = ER.materials.normalize(ER.sdf.scenes.erdtree.mats);
  for (const k of ['GROUND', 'PATH', 'CLIFF', 'BARK', 'BARK_DK', 'STONE', 'STONE_DK', 'GOLD']) {
    assert.equal(erdtree.byKey[k].solid, true, `erdtree ${k} solid`);
  }
  assert.equal(erdtree.byKey.CLOTH.doubleSided, true);
  assert.equal(erdtree.byKey.BANNER.doubleSided, true);
  assert.equal(erdtree.byKey.CANOPY.solid, false);

  const limgrave = ER.materials.normalize(ER.sdf.scenes.limgrave.mats);
  for (const k of ['GROUND', 'CLIFF', 'STONE', 'STONE_DK', 'WET_STONE', 'ROOF', 'TRUNK', 'MUD']) {
    assert.equal(limgrave.byKey[k].solid, true, `limgrave ${k} solid`);
  }
  assert.equal(limgrave.byKey.CLOTH.doubleSided, true);

  const caelid = ER.materials.normalize(ER.sdf.scenes.caelid.mats);
  for (const k of ['CRUST', 'CLIFF', 'ROT_BARK', 'BONE', 'RUST', 'STONE', 'SOIL', 'PALE', 'CHAR']) {
    assert.equal(caelid.byKey[k].solid, true, `caelid ${k} solid`);
  }
});

test('strict parsers reject trailing junk and empty strings', () => {
  assert.equal(typeof ER.core.parseIntStrict, 'function');
  assert.equal(typeof ER.core.parseNumStrict, 'function');
  assert.equal(ER.core.parseIntStrict('abc', 5, 0, 10), 5);
  assert.equal(ER.core.parseIntStrict('1abc', 5, 0, 10), 5);
  assert.equal(ER.core.parseIntStrict('1e3', 5, 0, 10), 5);
  assert.equal(ER.core.parseIntStrict('', 5, 0, 10), 5);
  assert.equal(ER.core.parseIntStrict(null, 5, 0, 10), 5);
  assert.equal(ER.core.parseIntStrict('7', 5, 0, 10), 7);
  assert.equal(ER.core.parseIntStrict('99', 5, 0, 10), 10);
  assert.equal(ER.core.parseIntStrict('-3', 5, 0, 10), 0);
  assert.equal(ER.core.parseNumStrict('abc'), null);
  assert.equal(ER.core.parseNumStrict(''), null);
  assert.equal(ER.core.parseNumStrict('   '), null);
  assert.equal(ER.core.parseNumStrict(null), null);
  assert.equal(ER.core.parseNumStrict('1.5'), 1.5);
});
