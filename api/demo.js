import { hostedDemoHandler } from '../src/hosted-demo.js';
import { instrument } from '../src/telemetry.js';

export default instrument(hostedDemoHandler(process.env.DESK_DEMO_KEY),'demo');
