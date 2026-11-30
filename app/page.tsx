"use client";

import App from "../src/App";
import CTraderConnection from "../src/CTraderConnection";
import CryptoPhoneCloudStatus from "../src/CryptoPhoneCloudStatus";
import DominionAdminGate from "../src/DominionAdminGate";

export default function HomePage() {
  return <DominionAdminGate><App /><CryptoPhoneCloudStatus /><CTraderConnection /></DominionAdminGate>;
}
