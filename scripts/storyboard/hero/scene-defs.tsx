import { kit } from './kit.ts';

// The gradients and blurs that the drawings share.
export function SceneDefs() {
  return (
    <>
      <kit.Def>
        <radialGradient id={kit.getID('sky')} cx={0.5} cy={0.5} r={0.8}>
          <stop offset={0} stop-color={kit.getColor('skyCenter')} />
          <stop offset={0.55} stop-color={kit.getColor('skyMiddle')} />
          <stop offset={1} stop-color={kit.getColor('skyEdge')} />
        </radialGradient>
      </kit.Def>
      <kit.Def>
        <radialGradient id={kit.getID('nebula')} cx={0.5} cy={0.5} r={0.5}>
          <stop offset={0} stop-color={kit.getColor('nebula')} stop-opacity={0.26} />
          <stop offset={1} stop-color={kit.getColor('nebula')} stop-opacity={0} />
        </radialGradient>
      </kit.Def>
      <kit.Def>
        <radialGradient id={kit.getID('haze')} cx={0.5} cy={0.5} r={0.5}>
          <stop offset={0} stop-color={kit.getColor('haze')} stop-opacity={0.35} />
          <stop offset={1} stop-color={kit.getColor('haze')} stop-opacity={0} />
        </radialGradient>
      </kit.Def>
      <kit.Def>
        <linearGradient id={kit.getID('slateTop')} x1={0} y1={0} x2={1} y2={1}>
          <stop offset={0} stop-color={kit.getColor('slateTop')} />
          <stop offset={1} stop-color={kit.getColor('slateTopEnd')} />
        </linearGradient>
      </kit.Def>
      <kit.Def>
        <filter id={kit.getID('soft')} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation={5} />
        </filter>
      </kit.Def>
      <kit.Def>
        <filter id={kit.getID('soft2')} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation={1.6} />
        </filter>
      </kit.Def>
    </>
  );
}
