import {createContext,useCallback,useContext,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {CreationScope} from './scope';
interface DirtyRegistry {register:(read:()=>boolean)=>()=>void;notify:()=>void;blocked:boolean}
export const CreationDirtyContext=createContext<DirtyRegistry|null>(null);
/** A field editor and any number of nested dialogs contribute independently.
 * Clearing one source must never clear another source's unsaved work. */
export function useCreationDirtyRegistry(){
 const sources=useRef(new Set<()=>boolean>());const workspace=useRef(false);const dirty=useRef(false);const [dirtyValue,setDirtyValue]=useState(false);
 const notify=useCallback(()=>{const value=workspace.current||[...sources.current].some(read=>read());dirty.current=value;setDirtyValue(value);},[]);
 const reportDirty=useCallback((value:boolean)=>{workspace.current=value;notify();},[notify]);
 const register=useCallback((read:()=>boolean)=>{sources.current.add(read);notify();return()=>{sources.current.delete(read);notify();};},[notify]);
 const clear=useCallback(()=>{workspace.current=false;sources.current.clear();dirty.current=false;setDirtyValue(false);},[]);
 const registry=useMemo(()=>({register,notify}),[register,notify]);
 return {dirty,dirtyValue,reportDirty,clear,registry};
}
/** Read live scope state so a logout/revocation cannot trap a departed identity. */
export function useCreationDialogDirty(value:boolean,scope:CreationScope){
 const registry=useContext(CreationDirtyContext);const current=useRef(value);const dismissed=useRef(false);
 current.current=dismissed.current?false:value;
 useLayoutEffect(()=>registry?.register(()=>current.current&&scope.isCurrent()),[registry?.register,scope]);
 useLayoutEffect(()=>{registry?.notify();},[registry?.notify,value]);
 const clear=useCallback(()=>{dismissed.current=true;current.current=false;registry?.notify();},[registry?.notify]);
 return clear;
}
