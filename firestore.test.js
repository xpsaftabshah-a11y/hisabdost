const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user: cannot read or write any user collections", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("groups").get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("expenses").get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("groups").doc("g1").set({
      userId: ALICE_UID,
      name: "Flatmates",
      category: "Flatmates",
      members: ["Me", "Rahul"],
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("UserProfile: owner create, partial update, cross-user denial, and shadow key rejection", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 2000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Aarav",
      monthlyBudgetLimit: 8000,
      currency: "INR",
      createdAt: now,
      updatedAt: now,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      monthlyBudgetLimit: 10000,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Bob cannot read or update Alice's profile
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).update({
      monthlyBudgetLimit: 1,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject ghost key
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("Groups, Expenses, Settlements: Kotlin-aligned create, update, list, and future timestamp rejection", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = new Date(Date.now() - 5000);

  // Create group
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("groups").doc("grp_flat").set({
      userId: ALICE_UID,
      name: "Flatmates",
      category: "Roommates",
      members: ["Aarav", "Rohan", "Kabir"],
      createdAt: now,
      updatedAt: now,
    })
  );

  // Update group members
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("groups").doc("grp_flat").update({
      members: ["Aarav", "Rohan", "Kabir", "Dev"],
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Create expense (no @DocumentId id field)
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("expenses").doc("exp_1").set({
      userId: ALICE_UID,
      groupId: "grp_flat",
      title: "Khana & Chai",
      amount: 450,
      dateLabel: "2026-12-14",
      monthKey: "2026-12",
      paidBy: "Aarav",
      splitType: "EQUAL",
      entryKind: "GROUP",
      splitBetween: ["Aarav", "Rohan", "Kabir"],
      splits: { Aarav: 150, Rohan: 150, Kabir: 150 },
      createdAt: now,
      updatedAt: now,
    })
  );

  // Reject tampered future timestamp
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("expenses").doc("exp_future").set({
      userId: ALICE_UID,
      groupId: "grp_flat",
      title: "Future bill",
      amount: 100,
      dateLabel: "2026-12-14",
      monthKey: "2026-12",
      paidBy: "Aarav",
      splitType: "EQUAL",
      entryKind: "GROUP",
      splitBetween: ["Aarav"],
      splits: { Aarav: 100 },
      createdAt: new Date(Date.now() + 60000),
      updatedAt: new Date(Date.now() + 60000),
    })
  );

  // Reject @DocumentId id field inside payload
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("expenses").doc("exp_with_id").set({
      id: "exp_with_id",
      userId: ALICE_UID,
      groupId: "grp_flat",
      title: "Bad payload",
      amount: 100,
      dateLabel: "2026-12-14",
      monthKey: "2026-12",
      paidBy: "Aarav",
      splitType: "EQUAL",
      entryKind: "GROUP",
      splitBetween: ["Aarav"],
      splits: { Aarav: 100 },
      createdAt: now,
      updatedAt: now,
    })
  );

  // Settlement record (create succeeds, update denied)
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("settlements").doc("set_1").set({
      userId: ALICE_UID,
      groupId: "grp_flat",
      groupName: "Flatmates",
      fromMember: "Rohan",
      toMember: "Aarav",
      amount: 150,
      dateLabel: "2026-12-14",
      createdAt: now,
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("settlements").doc("set_1").update({
      amount: 999,
    })
  );

  // List queries succeed for owner, fail for Bob
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("groups").get());
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("expenses").get());
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("settlements").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("groups").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("expenses").get());
});

test("ToolEntries: valid optional omitted fields, partial update, invalid toolId denied", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const now = new Date(Date.now() - 4000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("toolEntries").doc("tool_entry_1").set({
      userId: ALICE_UID,
      toolId: 61,
      title: "Ramesh Kirana Udhaar",
      subtitle: "Atta + Dal",
      amountValue: 420,
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("toolEntries").doc("tool_entry_1").update({
      status: "SETTLED",
      amountValue: 0,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject out-of-range toolId
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("toolEntries").doc("tool_entry_bad").set({
      userId: ALICE_UID,
      toolId: 105,
      title: "Invalid tool",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    })
  );
});
