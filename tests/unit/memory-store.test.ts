import { createMemoryStore } from "../../src/services/memory-store.js";
import { storeContract } from "../support/store-contract.js";

storeContract("memory", async () => createMemoryStore());
