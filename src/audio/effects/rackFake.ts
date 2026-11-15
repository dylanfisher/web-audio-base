/**
 * @role The fake AudioContext an effect graph is built against in a test: one recording node per
 *   factory a plugin calls, its AudioParams, and the readers a case needs to index them.
 * @instead The cases asserted on it live in the tests beside each plugin and the rack. Nothing
 *   here knows what an effect is.
 */
export type FakeParam = {
  value: number;
  ramps: [value: number, when: number][];
};

export type FakeNode = {
  name: string;
  connections: Set<FakeNode>;
};

export const asFakeNode = (node: AudioNode): FakeNode => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- the context below creates every node
  return node as unknown as FakeNode;
};

function fakeParam(): AudioParam & FakeParam {
  const ramps: FakeParam["ramps"] = [];
  const param = {
    value: 0,
    ramps,
    cancelAndHoldAtTime: () => param,
    cancelScheduledValues: () => param,
    setValueAtTime: () => param,
    linearRampToValueAtTime: (value: number, when: number) => {
      ramps.push([value, when]);
      return param;
    },
  };
  // oxlint-disable-next-line no-unsafe-type-assertion -- only the plugin and ramp surface is faked
  return param as unknown as AudioParam & FakeParam;
}

export function fakeContext() {
  const gains: (FakeNode & { gain: AudioParam & FakeParam })[] = [];

  const node = (name: string): FakeNode & AudioNode => {
    const connections = new Set<FakeNode>();
    const value = {
      name,
      connections,
      connect: (destination: AudioNode) => {
        connections.add(asFakeNode(destination));
        return destination;
      },
      // One destination, or all of them, which is the real node's own signature. Naming a
      // destination that is not connected throws, as the real node does with an
      // `InvalidAccessError`: a fake that shrugged at it would hide a double teardown until a
      // browser ran it.
      disconnect: (destination?: AudioNode) => {
        if (destination === undefined) {
          connections.clear();
          return;
        }
        const target = asFakeNode(destination);
        if (!connections.has(target)) {
          throw new Error(`${name} is not connected to what it was told to let go of`);
        }
        connections.delete(target);
      },
    };
    // oxlint-disable-next-line no-unsafe-type-assertion -- only connect/disconnect are exercised
    return value as unknown as FakeNode & AudioNode;
  };

  const context = {
    // The clock every instance is built on. It never moves here: a case reads what a plugin built.
    currentTime: 0,
    createGain: () => {
      const gain = Object.assign(node(`gain-${gains.length}`), { gain: fakeParam() });
      gains.push(gain);
      return gain;
    },
  };

  return {
    // oxlint-disable-next-line no-unsafe-type-assertion -- the plugins use only the factories above
    context: context as unknown as BaseAudioContext,
    gains,
    node,
  };
}

export function required<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`missing fake at index ${index}`);
  return value;
}
