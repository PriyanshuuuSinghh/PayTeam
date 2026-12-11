import { configureStore, createSlice } from "@reduxjs/toolkit";

// Keep the current browser session in memory; never persist it or expose it
// through the Redux DevTools integration.
const authSlice = createSlice({
  name: "auth",
  initialState: { status: "checking" },
  reducers: {
    replaceSession: (_state, action) => action.payload,
  },
});

export const { replaceSession } = authSlice.actions;

export const store = configureStore({
  reducer: { auth: authSlice.reducer },
  devTools: false,
});
