package com.xxmu.helper;
import java.util.*;
import java.nio.file.*;

final class TestJson {
    final String s;
    int i;
    TestJson(String s){this.s=s;}
    static Object read(Path p)throws Exception{return new TestJson(new String(Files.readAllBytes(p),"UTF-8")).value();}
    char peek(){while(Character.isWhitespace(s.charAt(i))) i++; return s.charAt(i);}
    boolean take(char c){if(peek()!=c)return false; i++;return true;}
    void need(char c){if(!take(c))throw new AssertionError(i);}
    String string(){
        need('"'); StringBuilder b=new StringBuilder();
        for(;;){
            char c=s.charAt(i++);
            if(c=='"')return b.toString();
            if(c=='\\'){
                c=s.charAt(i++);
                if(c=='u'){c=(char)Integer.parseInt(s.substring(i,i+4),16); i+=4;}
                else c="\b\f\n\r\t\"\\/".charAt("bfnrt\"\\/".indexOf(c));
            }
            b.append(c);
        }
    }
    Object value(){
        if(take('{')){
            Map<String,Object> m=new LinkedHashMap<>();
            if(!take('}')){do{String k=string();need(':');m.put(k,value());}while(take(','));need('}');}
            return m;
        }
        if(take('[')){
            List<Object> a=new ArrayList<>();
            if(!take(']')){do{a.add(value());}while(take(','));need(']');}
            return a;
        }
        if(peek()=='"')return string();
        int a=i;while(i<s.length() && ",]} \t\r\n".indexOf(s.charAt(i))<0)i++;
        String t=s.substring(a,i);
        if(t.equals("null"))return null;
        if(t.equals("true")||t.equals("false"))return Boolean.valueOf(t);
        if(t.matches("-?\\d+"))return Long.valueOf(t);
        return Double.valueOf(t);
    }
}
