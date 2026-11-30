"use client";

import App from "../src/App";
import CTraderConnection from "../src/CTraderConnection";
import CryptoPhoneCloudStatus from "../src/CryptoPhoneCloudStatus";

export default function HomePage() {
  return <><App /><CryptoPhoneCloudStatus /><CTraderConnection /></>;
}
